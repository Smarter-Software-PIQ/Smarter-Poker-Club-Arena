/**
 * LAW: OPERATOR SECURITY AUDIT LOG IS STRICTLY APPEND-ONLY AND ANON DEFINERS ARE HARDENED
 * (Wave 3 DB hardening, 2026-12-12).
 *
 * Pins:
 *  1. smarter_private.operator_security_audit_log is strictly append-only via
 *     zero-bypass BEFORE UPDATE/DELETE and BEFORE TRUNCATE triggers raising P0403.
 *  2. public.fn_record_operator_security_audit(...) is executable by service_role only
 *     (PUBLIC, anon, authenticated revoked) and checks caller privilege at runtime.
 *  3. Emergency money freeze/thaw (public.ca_emergency_money_freeze), role changes
 *     (public.role_changes), and admin role transitions (public.profiles role/is_admin)
 *     are automatically recorded via AFTER triggers.
 *  4. Trigger function fn_tournament_fee_names_its_player() is revoked from PUBLIC,
 *     anon and authenticated and removed from docs/security/anon-executable-definers.json.
 *  5. Native PostgreSQL concurrency & PII sweep proof exists under
 *     tests/sql/wave3-security-concurrency-and-pii-2026-12-12/run.sh.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = resolve(ROOT, 'supabase/migrations');

function findWave3Migration(): { name: string; sql: string } {
  const matches = readdirSync(MIG_DIR)
    .filter((f) => /^\d{14}_operator_security_audit_log_and_anon_definer_hardening\.sql$/.test(f))
    .sort();
  expect(matches.length).toBe(1);
  const name = matches[0];
  return { name, sql: readFileSync(resolve(MIG_DIR, name), 'utf8') };
}

describe('operator security audit log and anon definer hardening (wave 3)', () => {
  const { name, sql } = findWave3Migration();
  const code = sql.replace(/--[^\n]*/g, '');

  it('obeys transaction, timeout, live-proof, probe, and banned-dash invariants', () => {
    expect(sql).toMatch(/^-- @live-proof: .+/m);
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
    expect(code).toMatch(/SET\s+LOCAL\s+lock_timeout\s*=\s*'2s'/i);
    expect(code).toMatch(/SET\s+LOCAL\s+statement_timeout\s*=\s*'8s'/i);
    expect(sql).toContain('-- @probe-for: public.fn_record_operator_security_audit');
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it('defines smarter_private.operator_security_audit_log with zero-bypass immutability triggers', () => {
    expect(code).toMatch(
      /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+smarter_private\.operator_security_audit_log/i
    );
    expect(code).toMatch(
      /ALTER\s+TABLE\s+smarter_private\.operator_security_audit_log\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i
    );
    expect(code).toMatch(
      /REVOKE\s+ALL\s+ON\s+TABLE\s+smarter_private\.operator_security_audit_log\s+FROM\s+PUBLIC,\s*anon,\s*authenticated,\s*service_role/i
    );
    expect(code).toMatch(
      /GRANT\s+SELECT,\s*INSERT\s+ON\s+TABLE\s+smarter_private\.operator_security_audit_log\s+TO\s+service_role/i
    );
    expect(code).toContain('zz_operator_security_audit_log_append_only');
    expect(code).toContain('zz_operator_security_audit_log_no_truncate');
    expect(code).toContain("USING ERRCODE = 'P0403'");
    // Zero bypasses: never reads app.audit_erasure or relaxes on pg_trigger_depth().
    const immStart = code.indexOf('smarter_private.fn_operator_security_audit_immutable');
    const immEnd = code.indexOf('$fn$;', immStart);
    expect(immStart).toBeGreaterThan(-1);
    expect(immEnd).toBeGreaterThan(immStart);
    const immBody = code.slice(immStart, immEnd);
    expect(immBody).not.toContain('app.audit_erasure');
    expect(immBody).not.toContain('pg_trigger_depth');
  });

  it('restricts fn_record_operator_security_audit to service_role and wires freeze/role triggers', () => {
    expect(code).toMatch(
      /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.fn_record_operator_security_audit\(text,\s*text,\s*text,\s*uuid,\s*text,\s*jsonb\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i
    );
    expect(code).toMatch(
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.fn_record_operator_security_audit\(text,\s*text,\s*text,\s*uuid,\s*text,\s*jsonb\)\s+TO\s+service_role/i
    );
    expect(code).toContain('zz_operator_audit_emergency_money_freeze');
    expect(code).toContain('zz_operator_audit_role_changes');
    expect(code).toContain('zz_operator_audit_profile_admin_role');
  });

  it('revokes fn_tournament_fee_names_its_player from anon/PUBLIC and removes stale manifest entries', () => {
    expect(code).toMatch(
      /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.fn_tournament_fee_names_its_player\(\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated/i
    );
    const manifest = JSON.parse(
      readFileSync(resolve(ROOT, 'docs/security/anon-executable-definers.json'), 'utf8')
    ) as { allowed: Array<{ fn: string }> };
    const names = new Set(manifest.allowed.map((e) => e.fn.replace(/\(.*$/, '').trim()));
    for (const removed of [
      'fn_tournament_fee_names_its_player',
      'fn_home_is_group_staff',
      'fn_club_leaderboard_period_v2',
      'fn_club_tournament_leaderboard_folded',
      'get_home_group_public_detail',
      'get_venue_public_detail',
    ]) {
      expect(
        names.has(removed),
        `${removed} should no longer be in anon-executable-definers.json`
      ).toBe(false);
    }
    // Keep the 33 prior entries and allow exactly one new public reader,
    // the coarse map cell for an active, public Home Games group.
    const area = manifest.allowed.filter((entry) => entry.fn === 'hg_general_area(p_group uuid)');
    expect(area).toHaveLength(1);
    expect(manifest.allowed.length - area.length).toBe(33);
    expect(new Set(manifest.allowed.map((entry) => entry.fn)).size).toBe(34);
  });

  it('has a native PostgreSQL proof covering concurrency races and account-closure PII sweep', () => {
    const runSh = readFileSync(
      resolve(ROOT, 'tests/sql/wave3-security-concurrency-and-pii-2026-12-12/run.sh'),
      'utf8'
    );
    expect(runSh).toContain('fn_ca_daily_bonus_claim');
    expect(runSh).toContain('fn_promo_code_claim');
    expect(runSh).toContain('fn_club_bank_send');
    expect(runSh).toContain('fn_close_account');
    expect(runSh).toContain('operator_security_audit_log');
    expect(name).toMatch(/operator_security_audit_log_and_anon_definer_hardening\.sql$/);
  });
});
