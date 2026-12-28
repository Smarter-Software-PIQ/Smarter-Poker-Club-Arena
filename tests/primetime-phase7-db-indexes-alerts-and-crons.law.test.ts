/**
 * LAW: PRIME-TIME PHASE 7 DB CONCURRENT INDEXES, POOL/PRUNE PACING, F06 LANE, ALERT TWINS & CRONS (2026-12-24)
 *
 * Registry: docs/laws.d/tests-primetime-phase7-db-indexes-alerts-and-crons.md
 *
 * Permanently guards Phase 7 Prime-Time (19:45-22:30 America/Chicago) database,
 * concurrent-index, cron, alert-mirror, and hand-gap watch hardening:
 *   - supabase/migrations/20261224042900_primetime_phase7_push_outbox_indexes.sql
 *   - supabase/migrations/20261224043000_primetime_phase7_indexes_pool_addons_watch_alerts_and_crons.sql
 *   - supabase/migrations/20261224043100_primetime_phase7_breaks_f06_lane_alert_twins_bounty_hold.sql
 *   - scripts/ci/schema-manifest.d/primetime-phase7-db.json
 *   - scripts/sql/hand-gap-unintended-delay.sql
 *   - docs/attestation/cron-roster.tsv
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { lintMigration } from '../scripts/ci/migration-security-lint.mjs';
import { findTournamentHotRowLockViolations } from '../scripts/ci/check-migration-hot-row-locks.mjs';
import { declaredProofs, proofIsRunnable } from '../scripts/ci/check-migrations-are-live.mjs';
import { splitConcurrentPreamble } from '../scripts/ci/migration-concurrent-preamble.mjs';
import { tableSizeAndLockFindings } from '../scripts/ci/migration-table-size-and-lock-guard.mjs';
import { replacesMd5Pins } from '../scripts/ci/migration-stale-pins.mjs';

const ROOT = resolve(__dirname, '..');
const MIG0_NAME = '20261224042900_primetime_phase7_push_outbox_indexes.sql';
const MIG1_NAME = '20261224043000_primetime_phase7_indexes_pool_addons_watch_alerts_and_crons.sql';
const MIG2_NAME = '20261224043100_primetime_phase7_breaks_f06_lane_alert_twins_bounty_hold.sql';
const MIG0_SQL = readFileSync(join(ROOT, 'supabase/migrations', MIG0_NAME), 'utf8');
const MIG1_SQL = readFileSync(join(ROOT, 'supabase/migrations', MIG1_NAME), 'utf8');
const MIG2_SQL = readFileSync(join(ROOT, 'supabase/migrations', MIG2_NAME), 'utf8');
const WATCH_SCRIPT_SQL = readFileSync(
  join(ROOT, 'scripts/sql/hand-gap-unintended-delay.sql'),
  'utf8'
);
const CRON_ROSTER = readFileSync(join(ROOT, 'docs/attestation/cron-roster.tsv'), 'utf8');
const MANIFEST = JSON.parse(
  readFileSync(join(ROOT, 'scripts/ci/schema-manifest.d/primetime-phase7-db.json'), 'utf8')
) as { tables: string[]; functions: string[] };

const PHASE7_PUSH_OUTBOX_INDEXES = [
  'idx_push_outbox_pending_delivery',
  'idx_push_outbox_terminal_prune',
] as const;

const PHASE7_MAIN_INDEXES = [
  'idx_engine_maint_thaws_v3_complete_window',
  'idx_engine_maint_break_log_started_ended',
  'idx_tourn_rake_settlements_settled_cover',
  'idx_tourn_rake_settlements_unattributed_club',
  'idx_tourn_bounty_awards_table_reserved',
  'idx_tourn_bounty_awards_hand_id',
  'idx_profiles_horse_active_cover',
  'idx_profiles_human_vip_cover',
  'idx_tables_active_live_cover',
] as const;

const F06_LANE_OPERATIONS = [
  'allocate_hand_numbers_batch',
  'allocate_hand_number',
  'hand_number_state',
  'begin_and_retain_hand',
  'begin_hand',
  'retain_hand_continuation',
  'finish_hand',
  'cancel_prepared_hand',
  'cancel_retained_prepared_hand',
  'hand_post_commit_with_f06_receipt',
] as const;

function extractFunctionBlock(sql: string, signaturePrefix: string): string {
  const start = sql.indexOf(signaturePrefix);
  expect(start, `missing ${signaturePrefix}`).toBeGreaterThanOrEqual(0);
  const afterStart = sql.slice(start);
  const tagMatch = /AS\s+(\$[A-Za-z0-9_]*\$)/.exec(afterStart);
  expect(tagMatch, `missing dollar tag in ${signaturePrefix}`).not.toBeNull();
  const tag = tagMatch![1];
  const bodyStart = tagMatch!.index + tagMatch![0].length;
  const closePos = afterStart.indexOf(tag, bodyStart);
  expect(closePos, `unclosed ${tag} in ${signaturePrefix}`).toBeGreaterThan(bodyStart);
  const afterClose = closePos + tag.length;
  const tail = afterStart.slice(afterClose);
  const nextStmt = tail.search(
    /\n(?:CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|TABLE)|DO\s+\$|--\s+-{10,}|--\s+@probe-for:)/
  );
  const end = nextStmt >= 0 ? afterClose + nextStmt : afterStart.length;
  return afterStart.slice(0, end);
}

describe('Prime-Time Phase 7 ordinary migration hygiene, line budgets & CI static validators', () => {
  it('keeps all three ordinary migrations < 1,000 lines, 100% ASCII, free of hot-table DDL locks, and ending with COMMIT;', () => {
    for (const [name, sql] of [
      [MIG0_NAME, MIG0_SQL],
      [MIG1_NAME, MIG1_SQL],
      [MIG2_NAME, MIG2_SQL],
    ] as const) {
      expect(sql.split('\n').length, `${name} must stay < 1,000 lines`).toBeLessThan(1000);
      expect(sql).not.toContain('@install-window');
      expect(sql).not.toContain('daily-maintenance');
      expect(sql).not.toMatch(/[\u2013\u2014]/);
      expect(
        [...sql].every((ch) => {
          const c = ch.charCodeAt(0);
          return c === 9 || c === 10 || c === 13 || (c >= 32 && c <= 126);
        }),
        `${name} must contain strictly printable ASCII + whitespace`
      ).toBe(true);
      expect(sql).not.toMatch(/(?:DELETE\s+FROM|TRUNCATE)\s+smarter_private\.f06_hand_permits/i);
      expect(sql).not.toMatch(/ALTER\s+TABLE\s+(?:ONLY\s+)?(?:public\.)?tournaments\b/i);
      expect(sql).not.toMatch(
        /CREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\b[\s\S]{0,140}\bON\s+(?:public\.)?tournaments\b/i
      );
      expect(sql).toContain("SET LOCAL lock_timeout = '2s';");
      expect(sql).toContain("SET LOCAL statement_timeout = '8s';");
      expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);

      expect(migrationCostRisks(sql)).toEqual([]);
      expect(missingProbes(sql)).toEqual([]);
      expect(lintMigration(sql, name)).toEqual([]);
      expect(findTournamentHotRowLockViolations(sql, name)).toEqual([]);
      expect(tableSizeAndLockFindings(name, sql)).toEqual([]);

      const proofs = declaredProofs(sql);
      expect(proofs.length).toBeGreaterThanOrEqual(1);
      for (const proof of proofs) {
        expect(proofIsRunnable(proof), `non-runnable @live-proof in ${name}: ${proof}`).toBe(true);
      }
    }
    expect(replacesMd5Pins(MIG1_SQL).length).toBe(11);
    expect(replacesMd5Pins(MIG2_SQL).length).toBe(7);
    expect(MANIFEST.tables).toContain('ca_tournament_break_resumptions');
    expect(MANIFEST.functions).toContain('fn_ca_prune_push_outbox');
  });

  it('places all 11 concurrent indexes (2 push_outbox + 9 core) in pre-BEGIN preambles, verifies indisvalid/indisready/indislive, and names every index in @live-proof', () => {
    const split0 = splitConcurrentPreamble(MIG0_SQL);
    expect(split0.ok).toBe(true);
    if (!split0.ok) throw new Error(split0.reason);
    expect(split0.indexes.length).toBe(2);
    const proofs0Joined = declaredProofs(MIG0_SQL).join('\n');
    for (const idx of PHASE7_PUSH_OUTBOX_INDEXES) {
      expect(
        split0.indexes.some((entry: { name: string }) => entry.name === idx),
        `MIG0 preamble missing ${idx}`
      ).toBe(true);
      expect(split0.body).toContain(`'${idx}'`);
      expect(proofs0Joined).toContain(idx);
    }
    expect(split0.body).toContain('i.indisvalid AND i.indisready AND i.indislive');

    const split = splitConcurrentPreamble(MIG1_SQL);
    expect(split.ok).toBe(true);
    if (!split.ok) throw new Error(split.reason);
    expect(split.indexes.length).toBe(9);
    const proofsJoined = declaredProofs(MIG1_SQL).join('\n');
    for (const idx of PHASE7_MAIN_INDEXES) {
      expect(
        split.indexes.some((entry: { name: string }) => entry.name === idx),
        `preamble missing ${idx}`
      ).toBe(true);
      expect(split.body).toContain(`'${idx}'`);
      expect(proofsJoined).toContain(idx);
    }
    expect(split.body).toContain('i.indisvalid AND i.indisready AND i.indislive');
    expect(MIG1_SQL).toContain('-- @nullable: tournament_rake_settlements.settled_at');
    expect(MIG1_SQL).toContain('-- @nullable: tournament_bounty_awards.table_id');
    expect(MIG1_SQL).toContain('-- @nullable: tournament_bounty_awards.hand_id');
    // engine_maintenance_thaws.freeze_started_at is NOT NULL; partial index predicate must not name IS NOT NULL on it.
    const thawsIdxStmt = split.indexes.find(
      (entry: { name: string }) => entry.name === 'idx_engine_maint_thaws_v3_complete_window'
    )!.statement;
    expect(thawsIdxStmt).not.toMatch(/freeze_started_at\s+IS\s+NOT\s+NULL/i);
  });
});

describe('Prime-Time Phase 7 pool renewal, deterministic addons batch, stall/quiet watch, pacing & crons', () => {
  // History only: 20261227194152 took this exception out again, because the pool outgrew the
  // host. Law: tests/the-api-pool-is-renewed-in-prime-time.law.test.ts
  it('suppressed (until 20261227194152) PostgREST schema reload during 19:45-22:30 America/Chicago when no triggers_pgrst_reload DDL ran', () => {
    const poolBlock = extractFunctionBlock(
      MIG1_SQL,
      'CREATE OR REPLACE FUNCTION smarter_private.fn_renew_postgrest_pool()'
    );
    expect(MIG1_SQL).toContain(
      'CREATE TABLE IF NOT EXISTS smarter_private.postgrest_pool_renew_state'
    );
    expect(MIG1_SQL).toContain(
      'ALTER TABLE smarter_private.postgrest_pool_renew_state ENABLE ROW LEVEL SECURITY;'
    );
    expect(poolBlock).toContain("AT TIME ZONE 'America/Chicago'");
    expect(poolBlock).toContain("BETWEEN time '19:45' AND time '22:30'");
    expect(poolBlock).toContain('e.triggers_pgrst_reload');
    expect(poolBlock).toContain('FROM pg_catalog.pg_stat_activity');
    expect(poolBlock).toContain("PERFORM pg_notify('pgrst', 'reload schema');");
    expect(poolBlock).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.fn_renew_postgrest_pool() FROM PUBLIC, anon, authenticated, service_role;'
    );
  });

  it('orders fn_process_tournament_horse_addons_batch deterministically by paying_club_id ASC NULLS LAST, horse_id ASC', () => {
    const addonsBlock = extractFunctionBlock(
      MIG1_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_process_tournament_horse_addons_batch('
    );
    expect(addonsBlock).toContain('IF NOT public.fn_caller_is_engine() THEN');
    expect(addonsBlock).toContain('public.fn_seat_club_for_user(');
    expect(addonsBlock).toContain('AS paying_club_id');
    expect(addonsBlock).toContain('ORDER BY e.paying_club_id ASC NULLS LAST, e.horse_id ASC');
    expect(addonsBlock).toContain('LIMIT 32');
    expect(addonsBlock).toContain('WHEN query_canceled THEN');
    expect(addonsBlock.replace(/--[^\n]*/g, '')).not.toContain(
      'fn_ca_share_tournament_lane_for_rebuy'
    );
  });

  it('rewrites break_ended_at predicates sargably and adds empty-watch / zero-stall fast paths in stall watch', () => {
    const quietBlock = extractFunctionBlock(
      MIG1_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_ca_engine_quiet_reason('
    );
    expect(quietBlock).not.toMatch(/coalesce\s*\(\s*l\.break_ended_at/i);
    expect(quietBlock).toContain("'a maintenance break was in progress'");
    expect(quietBlock).toContain("'inside a logged maintenance break'");

    const ingestBlock = extractFunctionBlock(
      MIG1_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_ca_table_stall_watch_ingest('
    );
    expect(ingestBlock).toContain(
      'v_has_watch_rows := EXISTS (SELECT 1 FROM smarter_private.ca_table_stall_watch);'
    );
    expect(ingestBlock).toContain('IF v_has_watch_rows THEN');
    expect(ingestBlock).toContain("IF v_stalled_rows <> '[]'::jsonb THEN");
    expect(ingestBlock).toContain('FROM smarter_private.tournament_abort_targets a');
    expect(ingestBlock).toContain(
      'count(*) FILTER (WHERE w.intended_reason IS NULL AND w.people_waiting)'
    );
  });

  it('paces ca_roll_hand_stats_forward, sp_prune_hand_history, fn_prune_horse_adaptive_journal, cash cluster reapers, push_outbox prune, deep daily cron & weekly close', () => {
    // ca_roll_hand_stats_forward MUST use anchored DO edit, never CREATE OR REPLACE FUNCTION
    expect(MIG1_SQL).not.toMatch(
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?ca_roll_hand_stats_forward\s*\(/i
    );
    expect(MIG1_SQL).toContain('DO $edit_roll_hand_stats_forward$');
    expect(MIG1_SQL).toContain('CASE WHEN v_prime_time THEN 300 ELSE 2000 END');
    expect(MIG1_SQL).toContain('CASE WHEN v_prime_time THEN 1 ELSE 4 END');
    expect(MIG1_SQL).toContain(
      'IF clock_timestamp() < v_deadline AND (NOT v_prime_time OR v_total < 300) THEN'
    );

    const hhPruneBlock = extractFunctionBlock(
      MIG1_SQL,
      'CREATE OR REPLACE FUNCTION public.sp_prune_hand_history('
    );
    expect(hhPruneBlock).toContain('CASE WHEN v_prime_time THEN 15 ELSE 75 END');
    expect(hhPruneBlock).toContain("PERFORM set_config('statement_timeout', '4s', true);");
    expect(hhPruneBlock).toContain('PERFORM smarter_private.archive_pruned_hand_index(v_doomed);');

    const journalBlock = extractFunctionBlock(
      MIG1_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_prune_horse_adaptive_journal()'
    );
    expect(journalBlock).toContain('ORDER BY observed_at_ms LIMIT 1000');
    expect(journalBlock).toContain('CASE WHEN prime_time THEN 25 ELSE 250 END');
    expect(journalBlock).toContain('CASE WHEN prime_time THEN 2097152 ELSE 16777216 END');
    expect(journalBlock).toContain(
      "'membershipPending',CASE WHEN prime_time THEN false ELSE membership_pending END"
    );
    expect(journalBlock).toContain(
      "'retirementPending',CASE WHEN prime_time THEN false ELSE retirement_pending END"
    );
    expect(journalBlock).toContain(
      "'budgetReached',CASE WHEN prime_time THEN false ELSE budget_reached END"
    );

    const clusterBlock = extractFunctionBlock(
      MIG1_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_cash_clusters_tick_all_uncapped('
    );
    expect(clusterBlock).toContain('smarter_private.cash_cluster_reaper_state');
    expect(clusterBlock).toContain("interval '15 seconds'");
    expect(clusterBlock).toContain("interval '180 seconds'");

    const pushPruneBlock = extractFunctionBlock(
      MIG1_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_ca_prune_push_outbox('
    );
    expect(pushPruneBlock).toContain("po.status IN ('sent', 'skipped')");
    expect(pushPruneBlock).toContain("interval '14 days'");
    expect(pushPruneBlock).toContain('smarter_private.reliability_notifications');
    expect(pushPruneBlock).toContain('CASE WHEN v_prime_time THEN 500 ELSE 5000 END');
    expect(pushPruneBlock).toContain('FOR UPDATE OF po SKIP LOCKED');

    expect(MIG1_SQL).toContain("'tourney_money_conservation_deep_daily'");
    expect(MIG1_SQL).toContain("schedule := '26 11 * * *'");
    expect(CRON_ROSTER).toContain('tourney_money_conservation_deep_daily\t26 11 * * *');
    expect(CRON_ROSTER).not.toContain('tourney_money_conservation_deep_daily\t25 3 * * *');

    const weeklyBlock = extractFunctionBlock(
      MIG1_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_union_settlement_cascade_due()'
    );
    expect(weeklyBlock).toContain('smarter_private.weekly_accounting_sealed_periods');
    expect(weeklyBlock).toContain("'fast_exit', 'not_yet_due'");
    expect(weeklyBlock).toContain("'fast_exit', 'period_sealed'");
  });
});

describe('Prime-Time Phase 7 closed-break credit, direct-Postgres F06 lane, alert reconciliation & mystery_bounty_hold parity', () => {
  it('hooks fn_cancelled_tournament_parent_is_immutable without locking tournaments, closes browser EXECUTE on all definer trigger functions, and enforces mystery_bounty_hold <= 15000 ms across all 4 SQL graders', () => {
    expect(MIG2_SQL).toContain('CREATE TABLE IF NOT EXISTS public.ca_tournament_break_resumptions');
    expect(MIG2_SQL).not.toMatch(/REFERENCES\s+(?:public\.)?tournaments\b/i);
    expect(MIG2_SQL).not.toContain('fn_poker_guard_arena_structure');
    expect(MIG2_SQL).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_cancelled_tournament_parent_is_immutable()'
    );
    expect(MIG2_SQL).toContain(
      'LEAST(clock_timestamp(), COALESCE(OLD.break_ends_at, clock_timestamp()))'
    );
    expect(MIG2_SQL).toMatch(
      /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.fn_cancelled_tournament_parent_is_immutable\(\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated,\s*service_role;/i
    );
    expect(MIG2_SQL).toMatch(
      /REVOKE\s+EXECUTE\s+ON\s+FUNCTION\s+public\.fn_operational_alert_resolved_twin_closes_firing\(\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated;/i
    );
    expect(MIG2_SQL).toMatch(
      /REVOKE\s+EXECUTE\s+ON\s+FUNCTION\s+public\.fn_ca_incident_resolution_reaches_the_alerts\(\)\s+FROM\s+PUBLIC,\s*anon,\s*authenticated;/i
    );

    for (const sqlText of [WATCH_SCRIPT_SQL, MIG2_SQL]) {
      const normalized = sqlText.replace(/''/g, "'");
      expect(normalized).toContain('ca_tournament_break_resumptions');
      expect(normalized).toContain(
        "('addon_break', 'scheduled_break', 'hand_for_hand', 'final_table_redraw')"
      );
      expect(normalized).toContain("'mystery_bounty_hold'");
      expect(normalized).toContain('15000');
      expect(normalized).toContain('b.break_ended_at IS NULL OR b.break_ended_at >');
    }
    expect(WATCH_SCRIPT_SQL).not.toMatch(/COALESCE\s*\(\s*b\.break_ended_at/i);
  });

  it('fences smarter_private.fn_engine_f06_lane to session_user = engine_lightning_lane, owner = service_role, synchronous_commit = on, and the exact 10 F06 operations', () => {
    const f06LaneBlock = extractFunctionBlock(
      MIG2_SQL,
      'CREATE OR REPLACE FUNCTION smarter_private.fn_engine_f06_lane('
    );
    expect(f06LaneBlock).toContain(
      "IF session_user <> 'engine_lightning_lane' OR current_user <> 'service_role' THEN"
    );
    expect(f06LaneBlock).toContain(
      "RAISE EXCEPTION 'F06_LANE_SESSION_FORBIDDEN' USING ERRCODE = '42501'"
    );
    expect(f06LaneBlock).toContain("IF current_setting('synchronous_commit') <> 'on' THEN");
    expect(f06LaneBlock).toContain('PERFORM smarter_private.fn_smarter_data_api_pre_request();');
    for (const op of F06_LANE_OPERATIONS) {
      expect(f06LaneBlock, `missing F06 lane operation ${op}`).toContain(`WHEN '${op}' THEN`);
    }
    expect(MIG2_SQL).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.fn_engine_f06_lane(text, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(MIG2_SQL).toContain(
      'ALTER FUNCTION smarter_private.fn_engine_f06_lane(text, jsonb, jsonb) OWNER TO service_role;'
    );
    expect(MIG2_SQL).toContain(
      'GRANT EXECUTE ON FUNCTION smarter_private.fn_engine_f06_lane(text, jsonb, jsonb) TO engine_lightning_lane;'
    );
    expect(MIG2_SQL).toContain("EXECUTE 'ALTER ROLE engine_lightning_lane CONNECTION LIMIT 24';");
  });

  it('reconciles operational_alert_events zombie firing twins and single-stream sources without ever setting investigation_status = verified_fixed', () => {
    const twinBlock = extractFunctionBlock(
      MIG2_SQL,
      'CREATE OR REPLACE FUNCTION public.fn_operational_alert_resolved_twin_closes_firing()'
    );
    const reconcileBlock = extractFunctionBlock(
      MIG2_SQL,
      'CREATE OR REPLACE FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors('
    );
    for (const src of [
      'drift-incident-events-backfill',
      'club-arena.post-deploy-e2e',
      'club-arena.deploy-monitoring',
      'workers.deploy-error-poll',
      'worldhub.deploy-monitor',
      'engine-crash-alarm',
      'workers.scraper-watchdog',
      'horse-exposure-watch',
      'host-heartbeat',
    ]) {
      expect(twinBlock).toContain(`'${src}'`);
      expect(reconcileBlock).toContain(`'${src}'`);
    }
    expect(MIG2_SQL).not.toContain('verified_fixed');
    expect(twinBlock).toContain("'root_cause_verified', false");
    expect(reconcileBlock).toContain("'root_cause_verified', false");
    expect(MIG2_SQL).toContain("interval '4500 milliseconds'");
  });

  it('finds each stale alert mirror by a key, so the repair fits the install and the hourly job', () => {
    // 2026-12-24: the ORed text join ran past 8 s, the file rolled back two
    // times, and the migration that let players accept the terms waited behind it.
    const block = extractFunctionBlock(
      MIG2_SQL,
      'CREATE OR REPLACE FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors('
    );
    expect(block).not.toMatch(/\bOR\s+di\.id::text\s*=/i);
    expect(block).toMatch(/JOIN public\.ca_drift_incidents di ON di\.id::text = k\.incident_id/);
    expect(block).not.toMatch(/fa\.id::text\s*=/i);
    expect(block).not.toMatch(/\bOR\s+r\.payload\s*->>\s*'resolves'\s*=\s*f2\.event_key/i);
    expect(block).toContain("r.event_key = f2.event_key || ':resolved'");
    expect(block).toMatch(/WITH named AS MATERIALIZED/);
  });
});
