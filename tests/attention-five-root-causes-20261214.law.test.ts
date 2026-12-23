/**
 * NEEDS YOUR ATTENTION (5) - ROOT-CAUSE FIXES AND HARDENING (2026-12-14)
 *
 * Pins the root-cause fixes across migration
 * `20261215001322_attention_five_funding_watch_digest_deploy_provider_proof.sql`,
 * `20261214045424_maintenance_admission_waits_briefly_instead_of_starving.sql`,
 * and `docs/reliability-controller/alert-producer-resolution.json` so none of
 * the five 2026-12-13 digest items can quietly regress:
 *
 *  1. ProviderAccountWatchCoverageGap (`fn_provider_account_observe` +
 *     `alert-producer-resolution.json`): resolves firing
 *     `worldhub.provider-account-watch` alerts once a later run actually
 *     completes every affected endpoint and observes zero responses with that alert's HTTP
 *     status (401/403).
 *  2. Engine maintenance break announcement starvation
 *     (`smarter_private.maintenance_write_admission`): retains the bounded
 *     queued `pg_advisory_xact_lock(530090,1)` wait so overlapping shared lock
 *     holders cannot starve `:53` announcements.
 *  3. Engine deploy midnight-snapshot race (`fn_sp_daily_digest` &
 *     `fn_sp_original_alert_proof`): refreshes `health.deploys` in memory with
 *     12-hour `ca_engine_release_containment` / retry proof and proves
 *     `DailyDigest.deploy_failed` strictly (`deploy_containment_verified`).
 *  4. Free Buy funding watch 60s statement timeout
 *     (`fn_ca_free_buy_funding_watch`): bounds promo send/reversal scans to
 *     `min(fb.start_time) - interval '14 days'`, materializes
 *     `redemption_tourn_players` for `ticket_without_entry`, and fences
 *     `entry_without_ticket` and `early_prize_promo` with
 *     `CROSS JOIN LATERAL (... OFFSET 0)` so no linear-growth scan can return.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase/migrations');
const FIX_FILE = '20261215001322_attention_five_funding_watch_digest_deploy_provider_proof.sql';
const BREAK_FIX_FILE = '20261214045424_maintenance_admission_waits_briefly_instead_of_starving.sql';
const REGISTRY = join(ROOT, 'docs/reliability-controller/alert-producer-resolution.json');
const sql = readFileSync(join(MIG_DIR, FIX_FILE), 'utf8');

function newestMigrationMatching(
  needle: RegExp,
  floorFile = FIX_FILE
): { file: string; sql: string } {
  const files = readdirSync(MIG_DIR)
    .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f >= floorFile)
    .sort();
  let match = { file: floorFile, sql: readFileSync(join(MIG_DIR, floorFile), 'utf8') };
  for (const f of files) {
    const body = readFileSync(join(MIG_DIR, f), 'utf8');
    if (needle.test(body)) match = { file: f, sql: body };
  }
  return match;
}

describe('Needs Your Attention (5) root-cause fixes and hardening (20261215001322)', () => {
  it('uses one bounded transaction with pre-image/post-image pins, probes and live-proof', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toContain("SET LOCAL lock_timeout = '4s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '10s';");
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^-- @probe-exempt: public\.fn_ca_free_buy_funding_watch /m);
    expect(sql).toMatch(/^-- @probe-exempt: public\.fn_provider_account_observe /m);
    expect(sql).toMatch(/^-- @probe-exempt: public\.fn_sp_daily_digest /m);
    expect(sql).toMatch(/^-- @probe-for: public\.fn_sp_original_alert_proof$/m);
    expect(sql).not.toContain("public.fn_sp_daily_digest('2026-12-13'");
    for (const pre of [
      '6cd2d16f491fb84dfd7e155eb859f27a',
      '593ff831eae0bee9da9a02a9dd5b6200',
      '38d4cbbf199fb6d12bec10a713f8c72a',
      '713f180ba1f9c38fbcdc608d9dbacc6b',
    ]) {
      expect(sql).toContain(pre);
    }
    for (const post of [
      '0eb562f9da8882f498b16ee0bf95643b',
      '63ae70fc2ec79c5cb5cff86fa337b1ce',
      '8f20e9414481ada9cb9237ae92ce7ed6',
      'e26ecc5bd99baa9ac340fa5d1e52a367',
    ]) {
      expect(sql).toContain(post);
    }
  });

  it('LAW 1: fn_provider_account_observe resolves worldhub.provider-account-watch coverage gaps strictly and registry declares it', () => {
    const registry = JSON.parse(readFileSync(REGISTRY, 'utf8')).sources;
    expect(registry['worldhub.provider-account-watch']).toMatchObject({
      kind: 'in-function',
      resolvers: ['fn_provider_account_observe'],
    });
    const latest = newestMigrationMatching(
      /(?:CREATE OR REPLACE FUNCTION public\.fn_provider_account_observe\(|'public\.fn_provider_account_observe\(text,jsonb,jsonb,jsonb\)'::regprocedure)[\s\S]*ProviderAccountWatchCoverageGap/
    );
    expect(latest.sql).toContain("WHERE a.source = 'worldhub.provider-account-watch'");
    expect(latest.sql).toContain("AND a.alertname = 'ProviderAccountWatchCoverageGap'");
    expect(latest.sql).toContain("WHERE split_part(e.key, ':', 1) = p_payload->>'provider'");
    expect(latest.sql).toContain("AND e.value = p_payload->>'http_status'");
    expect(latest.sql).toContain(
      'AND smarter_private.fn_provider_coverage_restored(a.payload, p_coverage)'
    );
    expect(latest.sql).toContain("to_jsonb(r.id) = original.payload->'resolved_by_run_id'");
    expect(latest.sql).toContain('AND r.at >= v_last_firing_at');
    expect(latest.sql).toContain(
      'AND smarter_private.fn_provider_coverage_restored(original.payload, r.coverage)'
    );
    expect(latest.sql).toContain("AND original.alertname='ProviderAccountWatchCoverageGap') THEN");
  });

  it('LAW 2: smarter_private.maintenance_write_admission keeps its bounded queued lock wait against shared-holder starvation', () => {
    const latest = newestMigrationMatching(
      /CREATE OR REPLACE FUNCTION smarter_private\.maintenance_write_admission\(\)/,
      BREAK_FIX_FILE
    );
    expect(latest.sql).toContain(
      "set_config('lock_timeout',least(250,v_remaining_ms)::text||'ms',true)"
    );
    expect(latest.sql).toContain('pg_catalog.pg_advisory_xact_lock(530090,1)');
  });

  it('LAW 3: fn_sp_daily_digest refreshes health.deploys and fn_sp_original_alert_proof proves DailyDigest.deploy_failed via 12h containment/retry', () => {
    const latestDigest = newestMigrationMatching(
      /(?:CREATE OR REPLACE FUNCTION public\.fn_sp_daily_digest\(|'public\.fn_sp_daily_digest\(date,boolean\)'::regprocedure)/
    );
    expect(latestDigest.sql).toContain("jsonb_set(v_row.metrics, '{health,deploys}'");
    expect(latestDigest.sql).toContain('public.ca_engine_release_containment c');
    expect(latestDigest.sql).toContain(
      "WHEN it->>'rule' = 'deploy_failed'\n                            AND v_deploys_attempted > 0 AND v_deploys_shipped >= v_deploys_attempted THEN 'fixed'"
    );

    const latestProof = newestMigrationMatching(
      /(?:CREATE OR REPLACE FUNCTION public\.fn_sp_original_alert_proof\(|'public\.fn_sp_original_alert_proof\(bigint\)'::regprocedure)[\s\S]*DailyDigest\.deploy_failed/
    );
    expect(latestProof.sql).toContain("ELSIF original.source='sp-daily-digest'");
    expect(latestProof.sql).toContain("AND original.alertname='DailyDigest.deploy_failed'");
    expect(latestProof.sql).toContain("kind:='deploy_containment_verified'");
  });

  it('LAW 4: fn_ca_free_buy_funding_watch bounds promo scans and fences lateral probes so 60s timeouts cannot regress', () => {
    const latest = newestMigrationMatching(
      /(?:CREATE OR REPLACE FUNCTION public\.fn_ca_free_buy_funding_watch\(\)|'public\.fn_ca_free_buy_funding_watch\(\)'::regprocedure)[\s\S]*promo_send_legs/
    );
    expect(latest.sql).toContain("SELECT min(fb.start_time) - interval '14 days' AS min_ledger_at");
    expect(latest.sql).toContain('promo_send_legs AS MATERIALIZED');
    expect(latest.sql).toContain('promo_rev_legs AS MATERIALIZED');
    expect(latest.sql).toContain('redemption_tourn_players AS MATERIALIZED');
    expect(latest.sql).toContain(
      "AND cl.created_at >= GREATEST(c_cutoff_live, fb.start_time - interval '14 days')"
    );
    expect(latest.sql).toContain('OFFSET 0');
  });
});
