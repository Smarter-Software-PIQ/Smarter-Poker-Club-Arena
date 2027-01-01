/**
 * NEEDS YOUR ATTENTION (5) - WAVE 2 SYSTEMIC HARDENING (2026-12-15)
 *
 * Pins the Wave 2 systemic hardening in migration
 * `20261215062500_funding_watch_set_based_gtd_cron_stagger_and_proofs.sql`
 * and `scripts/reserve-migration-version.sh`:
 *
 *  1. Set-based `gtd` in `fn_ca_free_buy_funding_watch()`: replaces ~334
 *     row-by-row `fn_ca_guarantee_funding(t.id)` calls with `gtd_to`/`gtd_from`
 *     lateral index scans (`OFFSET 0`) and a single `gtd_sup` filter.
 *  2. Cron stagger: moves `ca-free-buy-funding-watch-15m` from `1,31 * * * *`
 *     to `13,43 * * * *` (clear of `:29` ratchet watch and `:31` key pruning).
 *  3. Deterministic proofs in `fn_sp_original_alert_proof(bigint)`:
 *     `provider_watch_clean_run` for `ProviderAccountWatchCoverageGap` and
 *     `maintenance_break_recovered_and_hardened` for `DailyDigest.break_failed`.
 *  4. No heavy full-day report probes inside `DO $probe$` blocks of migrations
 *     (`>= 20261215062500`) under `statement_timeout <= 10s`.
 *  5. Stale/unmounted worktree guard in `scripts/reserve-migration-version.sh`.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase/migrations');
const FIX_FILE = '20261215062500_funding_watch_set_based_gtd_cron_stagger_and_proofs.sql';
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

describe('Needs Your Attention (5) Wave 2 systemic hardening (20261215062500)', () => {
  it('uses one bounded transaction with exact pre/post-image MD5s, probe and live-proof', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toContain("SET LOCAL lock_timeout = '4s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '10s';");
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^-- @probe-exempt: public\.fn_ca_free_buy_funding_watch /m);
    expect(sql).toMatch(/^-- @probe-for: public\.fn_sp_original_alert_proof$/m);
    expect(sql).toContain('e26ecc5bd99baa9ac340fa5d1e52a367');
    expect(sql).toContain('8f20e9414481ada9cb9237ae92ce7ed6');
    expect(sql).toContain('27a87732863732e89eebecfa248f0f4e');
    expect(sql).toContain('4d06e0e4e52306e39f1d5e1073ec522d');
  });

  it('LAW 1: fn_ca_free_buy_funding_watch computes gtd set-based and staggers cron off :31', () => {
    const latest = newestMigrationMatching(
      /(?:CREATE OR REPLACE FUNCTION public\.fn_ca_free_buy_funding_watch\(\)|'public\.fn_ca_free_buy_funding_watch\(\)'::regprocedure)[\s\S]*gtd_t AS MATERIALIZED/
    );
    expect(latest.sql).toContain('gtd_t AS MATERIALIZED');
    expect(latest.sql).toContain('gtd_to AS (');
    expect(latest.sql).toContain('gtd_from AS (');
    expect(latest.sql).toContain('gtd_sup AS (');
    expect(latest.sql).toContain("PERFORM cron.alter_job(v_job_id, schedule := '13,43 * * * *');");
    expect(latest.sql).not.toMatch(/\bUPDATE\s+cron\.job\b/i);

    const redefineRe =
      /(?:CREATE OR REPLACE FUNCTION public\.fn_ca_free_buy_funding_watch\(\)|'public\.fn_ca_free_buy_funding_watch\(\)'::regprocedure)/;
    const laterRedefinitions = readdirSync(MIG_DIR)
      .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f > latest.file)
      .sort();
    for (const f of laterRedefinitions) {
      const body = readFileSync(join(MIG_DIR, f), 'utf8').replace(/--[^\n]*/g, '');
      if (!redefineRe.test(body)) continue;
      expect(body).not.toContain('fn_ca_guarantee_funding(');
      expect(body).not.toMatch(/ca-free-buy-funding-watch-15m[\s\S]*['"]1,31 \* \* \* \*['"]/);
    }
  });

  it('LAW 2: fn_sp_original_alert_proof proves ProviderAccountWatchCoverageGap and DailyDigest.break_failed deterministically', () => {
    const latest = newestMigrationMatching(
      /(?:CREATE OR REPLACE FUNCTION public\.fn_sp_original_alert_proof\(|'public\.fn_sp_original_alert_proof\(bigint\)'::regprocedure)[\s\S]*maintenance_break_recovered_and_hardened/
    );
    expect(latest.sql).toContain("kind:='provider_watch_clean_run'");
    expect(latest.sql).toContain('FROM smarter_private.provider_account_runs r');
    expect(latest.sql).toContain("kind:='maintenance_break_recovered_and_hardened'");
    expect(latest.sql).toContain('FROM public.ca_break_scorecards s');
  });

  it('LAW 3: no migration >= 20261215062500 calls heavy full-day report RPCs inside DO $probe$', () => {
    const heavyInProbe =
      /\b(?:fn_sp_daily_digest|fn_ca_promo_daily_digest|fn_ca_free_buy_funding_watch)\s*\(/;
    const files = readdirSync(MIG_DIR)
      .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f >= FIX_FILE)
      .sort();
    for (const f of files) {
      const body = readFileSync(join(MIG_DIR, f), 'utf8');
      const probes = body.match(/DO\s+\$probe\$[\s\S]*?\$probe\$;/g) || [];
      for (const block of probes) {
        expect(
          heavyInProbe.test(block),
          `${f}: DO $probe$ must not call heavy full-day report functions under 10s statement_timeout; use -- @probe-exempt:`
        ).toBe(false);
      }
    }
  });

  it('LAW 4: scripts/reserve-migration-version.sh skips non-existent worktree directories', () => {
    const script = readFileSync(join(ROOT, 'scripts/reserve-migration-version.sh'), 'utf8');
    expect(script).toContain('[ -d "$wt/$mig_dir" ] || continue');
  });
});
