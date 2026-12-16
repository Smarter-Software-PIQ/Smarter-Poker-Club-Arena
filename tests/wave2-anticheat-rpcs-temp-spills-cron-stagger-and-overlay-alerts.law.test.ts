/**
 * WAVE 2 SYSTEMIC DB HARDENING LAW (2026-12-16).
 *
 * Permanently guards migrations
 *   - 20261216225331_wave2_anticheat_rpcs_stat_index_temp_spills_cron_stagger_and_overlay_alerts.sql
 *   - 20261216225505_drop_invalid_hand_atomic_commits_bbj_stubs.sql
 * and their lockstep docs/attestation/cron-roster.tsv entries:
 *   1. idx_ca_hand_player_stat_user_asset_time built CONCURRENTLY outside BEGIN
 *      and verified indisvalid/indisready/indislive inside the transaction.
 *   2. detect_chip_dump_v1 and detect_bot_timing_v1 pinned to service_role-only
 *      EXECUTE, bounded work_mem/statement_timeout, and exact post-image MD5s.
 *   3. fn_ca_completed_without_a_champion materialized no-winner rewrite +
 *      scoped work_mem on all 5 hourly watch/gate functions, with all 3 watched
 *      guards declared via fn_ca_declare_guard_redefinition AFTER ALTER FUNCTION.
 *   4. Autovacuum reloptions on public.horse_mind_pairs and
 *      smarter_private.horse_dealt_hole_cards.
 *   5. 9-job pg_cron thundering-herd stagger off :00/:05/:10 synchronized in
 *      docs/attestation/cron-roster.tsv, with no later migration restoring every-5m
 *      or every-10m thundering-herd alignment on those 9 jobs.
 *   6. Class 5B (overlay_guard_settled) in fn_resolve_settled_financial_alerts
 *      requiring CANCELLED or COMPLETED + terminal receipt + zero-balance closed escrow,
 *      preserving Class 4B disposal logic and service_role-only ACL.
 *   7. Daily-maintenance migration 20261216225505 fail-closed against missing
 *      replacement index or valid/unique/constraint-backed targets when dropping
 *      the 4 legacy INVALID BBJ stubs on public.hand_atomic_commits.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');
const WAVE2_MIG =
  '20261216225331_wave2_anticheat_rpcs_stat_index_temp_spills_cron_stagger_and_overlay_alerts.sql';
const STUBS_MIG = '20261216225505_drop_invalid_hand_atomic_commits_bbj_stubs.sql';
const WAVE2_SQL = readFileSync(join(MIGRATIONS_DIR, WAVE2_MIG), 'utf8');
const STUBS_SQL = readFileSync(join(MIGRATIONS_DIR, STUBS_MIG), 'utf8');
const ROSTER = readFileSync(join(ROOT, 'docs', 'attestation', 'cron-roster.tsv'), 'utf8');

const STAGGERED_JOBS: Array<[string, string]> = [
  ['ca-engine-cutover-watch-5m', '1-59/5 * * * *'],
  ['ca-mint-velocity-5m', '2-59/5 * * * *'],
  ['ca-tournament-finished-not-completed-5m', '3-59/5 * * * *'],
  ['post-commit-stranded-watchdog-5m', '4-59/5 * * * *'],
  ['weekly-payout-readiness-0330', '1-59/5 * * * *'],
  ['ca-escrow-ttl-sweep-10m', '1-59/10 * * * *'],
  ['ca-merged-migration-install-watch-10m', '4-59/10 * * * *'],
  ['ca-quick-reconcile-5m', '8-59/10 * * * *'],
  ['ca-tournament-conservation-10m', '9-59/10 * * * *'],
];

const LATER_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql') && f > WAVE2_MIG)
  .sort()
  .map((f) => ({ name: f, sql: readFileSync(join(MIGRATIONS_DIR, f), 'utf8') }));

describe('Wave 2 systemic DB hardening law (20261216225331 + 20261216225505)', () => {
  it('builds idx_ca_hand_player_stat_user_asset_time CONCURRENTLY before BEGIN and verifies valid/ready/live', () => {
    const beginIdx = WAVE2_SQL.indexOf('\nBEGIN;\n');
    expect(beginIdx).toBeGreaterThan(0);
    const preamble = WAVE2_SQL.slice(0, beginIdx);
    const body = WAVE2_SQL.slice(beginIdx);

    expect(preamble).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_hand_player_stat_user_asset_time\n  ON public.ca_hand_player_stat (user_id, asset, created_at DESC, hand_id);'
    );
    expect(body).not.toMatch(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY/i);
    expect(body).toContain("c.relname = 'idx_ca_hand_player_stat_user_asset_time'");
    expect(body).toContain('i.indisvalid');
    expect(body).toContain('i.indisready');
    expect(body).toContain('i.indislive');
    expect(body).toContain("SET LOCAL lock_timeout = '4s';");
    expect(body).toContain("SET LOCAL statement_timeout = '10s';");
  });

  it('pins all 6 pre-image MD5s and all 8 post-image MD5s and enforces service_role-only grants on anti-cheat RPCs', () => {
    const preBlock = WAVE2_SQL.slice(
      WAVE2_SQL.indexOf('DO $preimage$'),
      WAVE2_SQL.indexOf('END $preimage$;')
    );
    const postBlock = WAVE2_SQL.slice(
      WAVE2_SQL.indexOf('DO $postimage$'),
      WAVE2_SQL.indexOf('END $postimage$;')
    );
    const prePairs = [...preBlock.matchAll(/\('([^']+)',\s*'([0-9a-f]{32})'\)/g)];
    const postPairs = [...postBlock.matchAll(/\('([^']+)',\s*'([0-9a-f]{32})'\)/g)];
    expect(prePairs).toHaveLength(6);
    expect(postPairs).toHaveLength(8);

    const postMap = new Map(postPairs.map((m) => [m[1], m[2]]));
    for (const [, sig, preMd5] of prePairs) {
      expect(postMap.has(sig), `missing post-image MD5 for ${sig}`).toBe(true);
      expect(postMap.get(sig)).not.toBe(preMd5);
    }

    for (const rpc of [
      'public.detect_chip_dump_v1(timestamptz, timestamptz, integer)',
      'public.detect_bot_timing_v1(timestamptz, timestamptz, integer)',
    ]) {
      expect(WAVE2_SQL).toContain(
        `REVOKE ALL ON FUNCTION ${rpc}\n  FROM PUBLIC, anon, authenticated;`
      );
      expect(WAVE2_SQL).toContain(`GRANT EXECUTE ON FUNCTION ${rpc}\n  TO service_role;`);
    }
  });

  it('declares all 3 watched guard work_mem updates AFTER ALTER FUNCTION and keeps autovacuum reloptions set', () => {
    const alterSupply = WAVE2_SQL.indexOf(
      "ALTER FUNCTION public.fn_ca_supply_snapshot() SET work_mem = '128MB';"
    );
    const alterBurnin = WAVE2_SQL.indexOf(
      "ALTER FUNCTION public.fn_ca_burnin_gate_tick() SET work_mem = '64MB';"
    );
    const alterMidway = WAVE2_SQL.indexOf(
      "ALTER FUNCTION public.fn_ca_midway_burnin_gate(integer) SET work_mem = '64MB';"
    );
    const declareBlock = WAVE2_SQL.indexOf('DO $declare_guards$');
    expect(alterSupply).toBeGreaterThan(0);
    expect(alterBurnin).toBeGreaterThan(0);
    expect(alterMidway).toBeGreaterThan(0);
    expect(declareBlock).toBeGreaterThan(Math.max(alterSupply, alterBurnin, alterMidway));

    for (const watched of [
      'fn_ca_supply_snapshot',
      'fn_ca_burnin_gate_tick',
      'fn_ca_midway_burnin_gate',
    ]) {
      expect(WAVE2_SQL).toContain(`'${watched}'`);
    }

    expect(WAVE2_SQL).toContain('ALTER TABLE public.horse_mind_pairs');
    expect(WAVE2_SQL).toContain('autovacuum_vacuum_scale_factor = 0.02');
    expect(WAVE2_SQL).toContain('ALTER TABLE smarter_private.horse_dealt_hole_cards');
    expect(WAVE2_SQL).toContain('autovacuum_vacuum_threshold = 2000');
  });

  it('staggers all 9 thundering-herd cron jobs in lockstep with docs/attestation/cron-roster.tsv', () => {
    for (const [jobname, schedule] of STAGGERED_JOBS) {
      expect(WAVE2_SQL).toContain(`'${jobname}'`);
      expect(WAVE2_SQL).toContain(`'${schedule}'`);
      const escaped = schedule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(ROSTER, `cron-roster.tsv missing staggered schedule for ${jobname}`).toMatch(
        new RegExp(`^${jobname}\\t${escaped}$`, 'm')
      );
      for (const later of LATER_MIGRATIONS) {
        const re = new RegExp(`${jobname}[\\s\\S]{0,120}\\*/(?:5|10)\\s+\\*\\s+\\*\\s+\\*\\s+\\*`);
        expect(
          later.sql,
          `${later.name} reverted ${jobname} back to thundering-herd */5 or */10`
        ).not.toMatch(re);
      }
    }
  });

  it('requires terminal receipt + zero-balance closed escrow for Class 5B COMPLETED HorseOverlayGuard alerts and preserves Class 4B', () => {
    expect(WAVE2_SQL).toContain("'overlay_guard_settled'");
    expect(WAVE2_SQL).toContain("'HorseOverlayGuard.guarantee_tracking_short'");
    expect(WAVE2_SQL).toContain("'HorseOverlayGuard.guarantee_exceeds_horse_supply'");
    expect(WAVE2_SQL).toContain('public.tournament_terminal_settlements s');
    expect(WAVE2_SQL).toContain('e.terminal_closed_at IS NOT NULL');
    expect(WAVE2_SQL).toContain('COALESCE(e.prize_balance, 0) = 0');
    expect(WAVE2_SQL).toContain('COALESCE(e.bounty_balance, 0) = 0');
    expect(WAVE2_SQL).toContain("position('exact_original_disposed_zero_chip' in v_new) = 0");
    expect(WAVE2_SQL).toContain("position('disposed_hand_remeasurement_v1' in v_new) = 0");
  });

  it('pins 20261216225505 to daily-maintenance and fails closed before dropping any of the 4 INVALID BBJ stubs', () => {
    expect(STUBS_SQL).toContain('-- @install-window: daily-maintenance');
    expect(STUBS_SQL).toContain('-- @locks: public.hand_atomic_commits');
    expect(STUBS_SQL).toContain('ca_club_bbj_only_receipt_measured_span');
    expect(STUBS_SQL).toContain("RAISE EXCEPTION 'refusing_to_drop_valid_index:");
    expect(STUBS_SQL).toContain("RAISE EXCEPTION 'refusing_to_drop_constraint_or_identity_index:");
    expect(STUBS_SQL).toContain("RAISE EXCEPTION 'refusing_to_drop_constraint_backed_index:");

    for (const stub of [
      'ca_club_bbj_only_commit_receipt_span',
      'ca_club_bbj_only_commit_span',
      'ca_club_bbj_only_commit_span_nov9',
      'ca_club_bbj_only_receipt_budget_span',
    ]) {
      expect(STUBS_SQL).toContain(`DROP INDEX IF EXISTS public.${stub};`);
    }
  });
});
