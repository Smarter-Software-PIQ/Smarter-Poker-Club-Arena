/**
 * NEEDS YOUR ATTENTION (4) - DATABASE ROOT-CAUSE FIXES AND HARDENING (2026-12-21)
 *
 * Pins the authoritative SQL fixes and cross-migration invariants for
 * `20261221140208_attention_four_orphaned_checks_digest_proof_and_test_week_winddown.sql`:
 *
 *  1. `public.fn_ca_orphaned_checks()` excludes per-user and per-operation
 *     interactive RPC doors (`p_user`, `p_operation`) while keeping all real
 *     fleet-wide checks and service_role posture audits monitored, exempts
 *     `run_inbox_delivery_check`, and closes drift `6d2f6169` once verified.
 *  2. `smarter_private.commander_test_week_tick()` winds down synthetic
 *     `commander-test-week-20261210` tournaments, cash games, sessions, seats,
 *     tables, dealer rotations, and `Commander test week daily auto-open`
 *     venue flags after its `2026-12-20 06:00:00+00` cutoff instead of exiting
 *     with orphaned open rooms.
 *  3. `public.fn_sp_daily_digest(date, boolean)` proves live outcome status and
 *     plain-English resolution for `production_check_failed` from
 *     `public.ca_production_check_outcomes` (`recovered` vs `not_picked_up`,
 *     never stranded in `tracked` / `resolution: null`), and every
 *     `dispatch: false` rule emitted by `fn_sp_digest_attention` has an
 *     explicit status/resolution branch in `fn_sp_daily_digest`.
 *  4. `smarter_private.fn_player_rake_share_calendar_cents` and
 *     `public.ca_player_rake_stats_calendar` short-circuit when the caller has
 *     no standing `player_rake_share_rules` row and pre-fetch diamond clubs once.
 *  5. Executes `scripts/ci/test-attention-four-db-root-causes-20261221-postgres.py`
 *     for end-to-end PostgreSQL 17 red-before / green-after execution proof.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase/migrations');
const FIX_FILE =
  '20261221140208_attention_four_orphaned_checks_digest_proof_and_test_week_winddown.sql';
const sql = readFileSync(join(MIG_DIR, FIX_FILE), 'utf8');

function newestMigrationMatching(
  needle: RegExp,
  floorFile = FIX_FILE
): { file: string; sql: string } {
  const files = readdirSync(MIG_DIR)
    .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f >= floorFile)
    .sort();
  let match = { file: floorFile, sql };
  for (const f of files) {
    const body = readFileSync(join(MIG_DIR, f), 'utf8');
    if (needle.test(body)) match = { file: f, sql: body };
  }
  return match;
}

describe('Needs Your Attention (4) DB root-cause fixes and hardening (20261221140208)', () => {
  it('uses one bounded transaction with pre/post-image MD5 pins, probes, zero banned dashes, and live-proof', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toContain("SET LOCAL lock_timeout = '3s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '10s';");
    expect(sql).not.toMatch(/[\u2013\u2014]/);
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^-- @probe-exempt: public\.fn_sp_daily_digest /m);
    expect(sql).toMatch(/^-- @probe-for: smarter_private\.commander_test_week_tick$/m);
    expect(sql).toMatch(/^-- @probe-for: public\.ca_player_rake_stats_calendar$/m);
    expect(sql).not.toContain('cron.schedule(');
    expect(sql).not.toContain('cron.unschedule(');

    for (const pre of [
      '017f27b1667e17a378553ff7cc7b5b98',
      '63ae70fc2ec79c5cb5cff86fa337b1ce',
      '80b6ea43bf5e168076d5e569d093465b',
      'e18523d6e81f65020d0c069f4ee04b08',
      '231e88d29189919ba19bcf2d8d2bafa0',
    ]) {
      expect(sql).toContain(pre);
    }
    for (const post of [
      '9effd24ddff26ae0a24664395080de17',
      '1cdddd36965dee245a4422df6d440b84',
      '53cc3e00354ce095bcf188b987265634',
      '4a4622f8fac091fe37d1498689f57f95',
      '6dff87f41b0ff534beb231285177639e',
    ]) {
      expect(sql).toContain(post);
    }
  });

  it('LAW 1: fn_ca_orphaned_checks excludes p_user/p_operation doors and exempts run_inbox_delivery_check', () => {
    const latest = newestMigrationMatching(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_ca_orphaned_checks\(\)/
    );
    expect(latest.sql).toContain(
      "pg_get_function_identity_arguments(p.oid) !~ '\\y(p_actor|p_op_id|p_operation|p_user|p_case_id|p_request_id|p_value|p_session_id)'"
    );
    expect(sql).toContain("'run_inbox_delivery_check'");
    expect(sql).toContain("closure_basis = 'verified_remeasured'");
  });

  it('LAW 2: time-boxed simulator commander_test_week_tick winds down synthetic tournaments, games, sessions, seats, and auto-opened rooms on expiry', () => {
    const latest = newestMigrationMatching(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+smarter_private\.commander_test_week_tick\(\)/
    );
    expect(latest.sql).toContain("IF v_now > TIMESTAMPTZ '2026-12-20 06:00:00+00' THEN");
    expect(latest.sql).toContain("settings->>'test_batch' = 'commander-test-week-20261210'");
    expect(latest.sql).toContain("'Commander test week daily auto-open'");
    expect(latest.sql).toContain('SET room_open = false');
    expect(latest.sql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.commander_test_week_tick() FROM PUBLIC, anon, authenticated, service_role;'
    );
  });

  it('LAW 3: fn_sp_daily_digest gives explicit outcome proof to production_check_failed and never strands a dispatch:false digest rule in tracked/null', () => {
    const latestDigest = newestMigrationMatching(
      /(?:CREATE OR REPLACE FUNCTION public\.fn_sp_daily_digest\(|'public\.fn_sp_daily_digest\(date,boolean\)'::regprocedure)/
    );
    expect(latestDigest.sql).toContain("WHEN it->>'rule' = 'production_check_failed' THEN");
    expect(latestDigest.sql).toContain(
      "WHEN check_group.passed_after = check_group.check_count THEN 'recovered'"
    );
    expect(latestDigest.sql).toContain('FROM public.ca_production_check_outcomes oc');

    // Every dispatch:false rule emitted by SQL digest attention builders must have
    // an explicit status/resolution branch in fn_sp_daily_digest so none falls into
    // `WHEN NOT (it ? 'alert_event_id') THEN 'tracked'` with resolution=NULL.
    for (const nonDispatchedRule of [
      'critical_alert_rising',
      'drift_past_deadline',
      'production_check_failed',
    ]) {
      expect(latestDigest.sql).toContain(`WHEN it->>'rule' = '${nonDispatchedRule}' THEN`);
    }
  });

  it('LAW 4: fn_player_rake_share_calendar_cents and ca_player_rake_stats_calendar short-circuit empty share rules and pre-fetch diamond clubs', () => {
    const latestShare = newestMigrationMatching(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+smarter_private\.fn_player_rake_share_calendar_cents\(/
    );
    expect(latestShare.sql).toContain('IF p_user IS NULL OR NOT EXISTS (');
    expect(latestShare.sql).toContain('FROM smarter_private.player_rake_share_rules r');
    expect(latestShare.sql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.fn_player_rake_share_calendar_cents(uuid, timestamptz, timestamptz, text)\n  FROM PUBLIC, anon, authenticated, service_role;'
    );

    const latestRake = newestMigrationMatching(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.ca_player_rake_stats_calendar\(/
    );
    expect(latestRake.sql).toContain('v_diamond_clubs := COALESCE(');
    expect(latestRake.sql).toContain(
      "coalesce(f.club_id = ANY(v_diamond_clubs), false) = (p_asset = 'diamonds')"
    );
  });

  it('EXECUTION PROOF: passes disposable PostgreSQL 17 red-before / green-after proof', () => {
    const res = spawnSync(
      'python3',
      [join(ROOT, 'scripts/ci/test-attention-four-db-root-causes-20261221-postgres.py')],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 60_000,
      }
    );
    expect(res.status, `PG17 proof failed:\n${res.stdout}\n${res.stderr}`).toBe(0);
  }, 60_000);
});
