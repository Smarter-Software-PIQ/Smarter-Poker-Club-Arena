/**
 * NEEDS YOUR ATTENTION (5) - WAVE 3 WIRING & PROOF HARDENING (2026-12-15)
 *
 * Pins the Wave 3 alert-resolver and proof wiring fixes in migration
 * `20261215143714_wave3_provider_token_resolver_and_break_proof.sql`:
 *
 *  1. `public.fn_provider_account_observe` resolves `ProviderAccountTokenExpiringSoon`
 *     alerts deterministically when a complete `vercel:token` listing no longer sees
 *     that token expiring within 14 days (and ignores non-positive/null `expiresAt`).
 *  2. `public.fn_sp_original_alert_proof(bigint)` proves
 *     `ProviderAccountTokenExpiringSoon` (`provider_token_rotated_or_removed`) and
 *     companion `owner-operational-notifications` `engine_break_failed:%` alerts
 *     (`maintenance_break_recovered_and_hardened`, e.g. alert `456058`).
 *  3. `docs/reliability-controller/alert-producer-resolution.json` documents both
 *     `ProviderAccountWatchCoverageGap` and `ProviderAccountTokenExpiringSoon`
 *     under `worldhub.provider-account-watch`.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase/migrations');
const FIX_FILE = '20261215143714_wave3_provider_token_resolver_and_break_proof.sql';
const sql = readFileSync(join(MIG_DIR, FIX_FILE), 'utf8');

function newestMigrationMatching(needle: RegExp): { file: string; sql: string } {
  const files = readdirSync(MIG_DIR)
    .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f >= FIX_FILE)
    .sort();
  let match = { file: FIX_FILE, sql };
  for (const f of files) {
    const body = readFileSync(join(MIG_DIR, f), 'utf8');
    if (needle.test(body)) match = { file: f, sql: body };
  }
  return match;
}

describe('Needs Your Attention (5) Wave 3 wiring and proof hardening (20261215143714)', () => {
  it('uses one bounded transaction with exact pre/post-image MD5s, probe and live-proof', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toContain("SET LOCAL lock_timeout = '4s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '10s';");
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^-- @probe-exempt: public\.fn_provider_account_observe /m);
    expect(sql).toMatch(/^-- @probe-for: public\.fn_sp_original_alert_proof$/m);
    expect(sql).toContain('0eb562f9da8882f498b16ee0bf95643b');
    expect(sql).toContain('abcedc15c2bec94f76a5d14b6f95a55c');
    expect(sql).toContain('4d06e0e4e52306e39f1d5e1073ec522d');
    expect(sql).toContain('9d841dc941b51f93293001675269bc27');
  });

  it('LAW 1: fn_provider_account_observe resolves ProviderAccountTokenExpiringSoon on complete vercel:token runs', () => {
    const latest = newestMigrationMatching(
      /(?:CREATE OR REPLACE FUNCTION public\.fn_provider_account_observe\(|'public\.fn_provider_account_observe\(text,jsonb,jsonb,jsonb\)'::regprocedure)[\s\S]*ProviderAccountTokenExpiringSoon/
    );
    expect(latest.sql).toContain("AND a.alertname = 'ProviderAccountTokenExpiringSoon'");
    expect(latest.sql).toContain(`@> '["vercel:token"]'::jsonb`);
    expect(latest.sql).toContain('::double precision > 0');
  });

  it('LAW 2: fn_sp_original_alert_proof proves ProviderAccountTokenExpiringSoon and owner-operational-notifications engine_break_failed', () => {
    const latest = newestMigrationMatching(
      /(?:CREATE OR REPLACE FUNCTION public\.fn_sp_original_alert_proof\(|'public\.fn_sp_original_alert_proof\(bigint\)'::regprocedure)[\s\S]*provider_token_rotated_or_removed/
    );
    expect(latest.sql).toContain("kind:='provider_token_rotated_or_removed'");
    expect(latest.sql).toContain("original.source='owner-operational-notifications'");
    expect(latest.sql).toContain("original.alertname LIKE 'engine_break_failed:%'");
  });

  it('LAW 3: alert-producer-resolution.json documents both coverage gap and expiring token alerts for worldhub.provider-account-watch', () => {
    const registry = JSON.parse(
      readFileSync(join(ROOT, 'docs/reliability-controller/alert-producer-resolution.json'), 'utf8')
    );
    const entry = registry.sources['worldhub.provider-account-watch'];
    expect(entry).toBeDefined();
    expect(entry.condition).toContain('ProviderAccountWatchCoverageGap');
    expect(entry.condition).toContain('ProviderAccountTokenExpiringSoon');
  });
});
