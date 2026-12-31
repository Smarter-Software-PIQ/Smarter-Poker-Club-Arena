/**
 * LAW: WAVE 6C DB AUDIT HARDENING, OPTION A HORSE AUTH, STATS RETENTION,
 * SET-BASED TOURNAMENT ROSTER VIEW, CONCURRENT INDEXES & CRON SYNC (2026-12-16)
 *
 * Registry: docs/laws.d/tests-wave6c-db-audit-hardening.md
 *
 * Guards all Wave 6C permanent root-cause fixes in migration
 * 20261216114500_wave6c_diamond_spins_stats_roster_indexes_and_cron_sync.sql,
 * docs/attestation/cron-roster.tsv, and server/scripts/holdem-tournament-raise-defence-export.sql:
 *   1. Migration passes transaction shape, timeouts, dash, cost-budget,
 *      hot-row-lock, security-lint, probe, concurrent index hygiene, and
 *      runnable -- @live-proof: gates.
 *   2. Option A fix for public.fn_horse_diamond_spins(uuid,text,jsonb) and
 *      public.fn_caller_session_is_live(): restores role='authenticated' so
 *      fn_active_maintenance_release_boundary() succeeds under non-trusted
 *      PostgREST session_user while PG_CONTEXT allows ONLY verified horses
 *      routed through the engine-only fn_horse_diamond_spins door.
 *   3. public.ca_roll_hand_stats_forward() groups retention strictly by
 *      (user_id, asset) via CROSS JOIN LATERAL, filters DELETE via
 *      unnest(v_over_users, v_over_assets), guards with clock_timestamp() <
 *      v_deadline, and pins SET search_path TO 'public', 'pg_temp'.
 *   4. public.tournament_players_public stays a single-base-relation view
 *      (FROM public.tournament_players tp, security_invoker = false, zero UNION,
 *      anon/authenticated/service_role SELECT) with set-based InitPlan auth
 *      and zero per-row fn_ca_can_read_tournament_roster call.
 *   5. Concurrent partial indexes on tournament_players and smarter_private.f06_attempts,
 *      guarded drops of idx_horse_capture_unfinished_order and
 *      idx_cron_execution_log_job_started, and aggressive autovacuum on
 *      f06_attempts, f06_operations, tournament_payouts, tournament_rake_settlements.
 *   6. fn_ca_table_stall_watch_tick sets statement_timeout='15s', pins
 *      search_path TO 'public', 'pg_temp', and saves/restores CURLOPT_TIMEOUT_MS
 *      across both normal and exception paths.
 *   7. Cron decongestion via cron.alter_job keeps rake-bbj-invariant-audit-hourly
 *      at :09, club-tournament-leaderboard-fold at :24,:54, and retention-sweep
 *      at :33 synced in cron-roster.tsv (198 active jobs).
 *   8. server/scripts/holdem-tournament-raise-defence-export.sql materializes
 *      CTE h and prefers horse_exploit_dealt_count before jsonb_array_length(players).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findTournamentHotRowLockViolations } from '../scripts/ci/check-migration-hot-row-locks.mjs';
import { extractMigrationMd5Pins } from '../scripts/ci/check-migration-preimage-collisions.mjs';
import { declaredProofs, proofIsRunnable } from '../scripts/ci/check-migrations-are-live.mjs';
import { findBannedDashLines } from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { lintMigration } from '../scripts/ci/migration-security-lint.mjs';
import { replacesMd5Pins } from '../scripts/ci/migration-stale-pins.mjs';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { sliceBetween } from './helpers/sourceWindow';
import {
  extractAlteredCronSchedules,
  findConcurrentIndexHygieneViolations,
} from './wave5c-cron-spread-and-concurrent-index-hygiene.law.test';
import { rosterKeepsOrSupersedes } from './helpers/cronRosterSupersession';

const ROOT = join(__dirname, '..');
const MIGRATION_FILE = '20261216114500_wave6c_diamond_spins_stats_roster_indexes_and_cron_sync.sql';
const MIGRATION_PATH = `supabase/migrations/${MIGRATION_FILE}`;
const ROSTER_PATH = join(ROOT, 'docs', 'attestation', 'cron-roster.tsv');
const RAISE_DEFENCE_EXPORT_PATH = join(
  ROOT,
  'server',
  'scripts',
  'holdem-tournament-raise-defence-export.sql'
);

describe('LAW: Wave 6C DB audit hardening, Option A horse auth, stats retention, roster view, indexes, and cron sync', () => {
  const sql = readFileSync(join(ROOT, MIGRATION_PATH), 'utf8');

  it('satisfies transaction shape, timeouts, dash, cost-budget, hot-row-lock, security-lint, probe, concurrent-index hygiene, and runnable live-proof gates', () => {
    expect(migrationTransactionShape(MIGRATION_FILE, sql)).toMatchObject({ ok: true });
    expect(sql).toContain("SET LOCAL lock_timeout = '2s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '8s';");
    expect(findBannedDashLines(sql)).toEqual([]);
    expect(migrationCostRisks(MIGRATION_FILE, sql)).toEqual([]);
    expect(findTournamentHotRowLockViolations(sql, MIGRATION_PATH)).toEqual([]);
    expect(lintMigration(sql)).toEqual([]);
    expect(missingProbes(sql)).toEqual([]);
    expect(findConcurrentIndexHygieneViolations(sql)).toEqual([]);

    const proofs = declaredProofs(sql);
    expect(proofs.length).toBeGreaterThanOrEqual(1);
    for (const proof of proofs) {
      expect(proofIsRunnable(proof), proof).toBe(true);
    }
  });

  it('pins exact pre-images, post-images, ACL checks, and probes for all 4 patched functions', () => {
    expect(replacesMd5Pins(sql)).toEqual([
      {
        signature: 'public.fn_horse_diamond_spins(uuid,text,jsonb)',
        md5: '1990b9ed604cf7779f53f8ccba2ee849',
      },
      {
        signature: 'public.fn_caller_session_is_live()',
        md5: '23ffeea99f9d9e76102ecbf6185222c0',
      },
      {
        signature: 'public.ca_roll_hand_stats_forward()',
        md5: '3ef21209aa82894251c48f979ce071ab',
      },
      {
        signature: 'public.fn_ca_table_stall_watch_tick(bigint)',
        md5: 'b9ea228e49fbe79328565997eb3a4d3f',
      },
    ]);

    const { preImages, postImages } = extractMigrationMd5Pins(sql);
    expect(
      preImages.map((p: { normalizedSig: string; md5: string }) => [p.normalizedSig, p.md5])
    ).toEqual(
      expect.arrayContaining([
        ['public.fn_horse_diamond_spins(uuid,text,jsonb)', '1990b9ed604cf7779f53f8ccba2ee849'],
        ['public.fn_caller_session_is_live()', '23ffeea99f9d9e76102ecbf6185222c0'],
        ['public.ca_roll_hand_stats_forward()', '3ef21209aa82894251c48f979ce071ab'],
        ['public.fn_ca_table_stall_watch_tick(bigint)', 'b9ea228e49fbe79328565997eb3a4d3f'],
      ])
    );
    expect(
      postImages.map((p: { normalizedSig: string; md5: string }) => [p.normalizedSig, p.md5])
    ).toEqual(
      expect.arrayContaining([
        ['public.fn_horse_diamond_spins(uuid,text,jsonb)', 'de6567e171c22de0fce22441706e2f3c'],
        ['public.fn_caller_session_is_live()', '24d15724852b977820858d7f53760670'],
        ['public.ca_roll_hand_stats_forward()', '5715ffe6bf95331d41f2f2100f8dc4f8'],
        ['public.fn_ca_table_stall_watch_tick(bigint)', '1022c3130e511be461f42081fe286452'],
      ])
    );

    expect(sql).toContain('-- @probe-for: public.fn_horse_diamond_spins');
    expect(sql).toContain('-- @probe-for: public.fn_caller_session_is_live');
    expect(sql).toContain('-- @probe-for: public.ca_roll_hand_stats_forward');
    expect(sql).toContain('-- @probe-exempt: public.fn_ca_table_stall_watch_tick');
  });

  it('fixes fn_horse_diamond_spins via Option A without weakening browser session revocation', () => {
    const spinsEdit = sliceBetween(
      sql,
      'DO $edit_horse_diamond_spins$',
      'END $edit_horse_diamond_spins$;'
    );
    expect(spinsEdit).toContain(
      "jsonb_build_object('sub', p_horse_id, 'role', 'authenticated')::text, true);"
    );
    expect(spinsEdit).toContain(
      "PERFORM set_config('request.jwt.claim.role', 'authenticated', true);"
    );
    expect(spinsEdit).toContain('fn_horse_diamond_spins acl changed');

    const sessEdit = sliceBetween(
      sql,
      'DO $edit_caller_session_is_live$',
      'END $edit_caller_session_is_live$;'
    );
    expect(sessEdit).toContain('GET DIAGNOSTICS v_stack = PG_CONTEXT;');
    expect(sessEdit).toContain("v_stack ~ 'function (public[.])?fn_horse_diamond_spins[(]'");
    expect(sessEdit).toContain('WHERE p.id = auth.uid() AND p.is_horse IS TRUE');
    expect(sessEdit).toContain('fn_caller_session_is_live acl changed');

    const probeBlock = sliceBetween(
      sql,
      '-- @probe-for: public.fn_horse_diamond_spins',
      '-- @probe-for: public.ca_roll_hand_stats_forward'
    );
    expect(probeBlock).toContain('fn_caller_session_is_live() IS NOT FALSE');
    expect(probeBlock).toContain('public.fn_active_maintenance_release_boundary()');
    expect(probeBlock).toContain("'crash_cashout'");
    expect(probeBlock).toContain('That Round Could Not Be Found');
  });

  it('fixes ca_roll_hand_stats_forward retention to per-(user_id, asset), guards with v_deadline, and pins pg_temp', () => {
    const rollEdit = sliceBetween(
      sql,
      'DO $edit_roll_hand_stats_forward$',
      'END $edit_roll_hand_stats_forward$;'
    );
    expect(rollEdit).toContain("SET search_path TO 'public', 'pg_temp'");
    expect(rollEdit).toContain('IF clock_timestamp() < v_deadline THEN');
    expect(rollEdit).toContain('SELECT DISTINCT t.user_id, t.asset');
    expect(rollEdit).toContain('CROSS JOIN LATERAL');
    expect(rollEdit).toContain('GROUP BY s1.user_id, s1.asset');
    expect(rollEdit).toContain('HAVING count(*) > 1000');
    expect(rollEdit).toContain('JOIN unnest(v_over_users, v_over_assets) AS o(user_id, asset)');
    expect(rollEdit).toContain('ca_roll_hand_stats_forward acl changed');
  });

  it('rewrites public.tournament_players_public as a set-based single-base-relation view without UNION or per-row roster helper', () => {
    const viewStmt = sliceBetween(
      sql,
      'CREATE OR REPLACE VIEW public.tournament_players_public',
      'GRANT SELECT ON public.tournament_players_public'
    );
    expect(viewStmt).toContain('WITH (security_invoker = false) AS');
    expect(viewStmt).toContain('FROM public.tournament_players tp');
    expect(viewStmt).toContain(
      'LEFT JOIN public.ca_closed_player_labels closed ON closed.id = tp.user_id'
    );
    expect(viewStmt).toContain(
      'LEFT JOIN public.tournaments auth_t ON auth_t.id = tp.tournament_id'
    );
    expect(viewStmt).not.toMatch(/\bUNION\b/i);
    expect(viewStmt).not.toContain('fn_ca_can_read_tournament_roster');
    expect(sql).toContain(
      'GRANT SELECT ON public.tournament_players_public TO anon, authenticated, service_role;'
    );
  });

  it('builds the two partial concurrent indexes, safely drops the two unused/duplicate indexes, tunes 4 autovacuum tables, and hardens stall-watch tick', () => {
    const preamble = sliceBetween(
      sql,
      '-- Pre-transaction concurrent partial index preamble',
      '\nBEGIN;\n'
    );
    expect(preamble).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_players_active_table_seat'
    );
    expect(preamble).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_f06_attempts_active_dest_chair'
    );

    expect(sql).toContain('idx_cron_execution_log_job_status_started');
    expect(sql).toContain('DROP INDEX IF EXISTS public.idx_horse_capture_unfinished_order;');
    expect(sql).toContain('DROP INDEX IF EXISTS public.idx_cron_execution_log_job_started;');

    for (const tbl of [
      'smarter_private.f06_attempts',
      'smarter_private.f06_operations',
      'public.tournament_payouts',
      'public.tournament_rake_settlements',
    ]) {
      expect(sql).toContain(`ALTER TABLE ${tbl} SET (`);
    }

    const stallEdit = sliceBetween(
      sql,
      'DO $edit_stall_watch_tick$',
      'END $edit_stall_watch_tick$;'
    );
    expect(stallEdit).toContain("SET search_path TO 'public', 'pg_temp'");
    expect(stallEdit).toContain("SET statement_timeout TO '15s'");
    expect(stallEdit).toContain('extensions.http_list_curlopt()');
    expect(stallEdit).toContain('extensions.http_reset_curlopt()');
    expect(stallEdit).toContain('fn_ca_table_stall_watch_tick acl changed');
  });

  it('decongests all 3 cron jobs via cron.alter_job and keeps docs/attestation/cron-roster.tsv synced', () => {
    expect(extractAlteredCronSchedules(sql)).toEqual([
      { jobname: 'rake-bbj-invariant-audit-hourly', schedule: '9 * * * *' },
      { jobname: 'club-tournament-leaderboard-fold', schedule: '24,54 * * * *' },
      { jobname: 'retention-sweep', schedule: '33 * * * *' },
    ]);

    const roster = readFileSync(ROSTER_PATH, 'utf8');
    // The active count moves with later migrations (198 at Wave 6C; 199 from
    // 20261218031113); the-scheduled-work-roster-is-pinned pins the number.
    expect(roster.split('\n').filter((l) => l && !l.startsWith('#')).length).toBeGreaterThanOrEqual(
      198
    );
    // The roster records what the migrations set: this migration's schedule,
    // or one a newer migration gives the same job on purpose (for example
    // 20261217185840 moved the leaderboard fold out of the hourly break).
    const version = MIGRATION_FILE.slice(0, 14);
    for (const [job, schedule] of [
      ['rake-bbj-invariant-audit-hourly', '9 * * * *'],
      ['club-tournament-leaderboard-fold', '24,54 * * * *'],
      ['retention-sweep', '33 * * * *'],
    ] as const) {
      expect(rosterKeepsOrSupersedes(job, schedule, version)).toMatchObject({ ok: true });
    }
  });

  it('refuses a roster schedule that no migration set', () => {
    const version = MIGRATION_FILE.slice(0, 14);
    const handEdited = new Map([['club-tournament-leaderboard-fold', '7,37 * * * *']]);
    expect(
      rosterKeepsOrSupersedes(
        'club-tournament-leaderboard-fold',
        '24,54 * * * *',
        version,
        handEdited
      )
    ).toMatchObject({ ok: false });
    const pinned = new Map([['club-tournament-leaderboard-fold', '24,54 * * * *']]);
    expect(
      rosterKeepsOrSupersedes('club-tournament-leaderboard-fold', '24,54 * * * *', version, pinned)
    ).toMatchObject({ ok: true, via: 'pinning migration' });
  });

  it('keeps holdem-tournament-raise-defence-export.sql materialized and indexed on horse_exploit_dealt_count', () => {
    const exportSql = readFileSync(RAISE_DEFENCE_EXPORT_PATH, 'utf8');
    expect(exportSql).toMatch(/\bwith\s+h\s+as\s+materialized\s*\(/i);
    expect(exportSql).toContain(
      'coalesce(horse_exploit_dealt_count, jsonb_array_length(players)) >= 3'
    );
  });
});
