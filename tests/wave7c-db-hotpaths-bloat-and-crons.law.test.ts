/**
 * LAW: WAVE 7C DB HOT-PATH INDEXES, CRONS, BLOAT & MESSENGER BATCHING (2026-12-16)
 *
 * Registry: docs/laws.d/tests-wave7c-db-hotpaths-bloat-and-crons.md
 *
 * Permanently guards the Wave 7C database migrations:
 *   - supabase/migrations/20261216163000_wave7c_hotpath_indexes_crons_and_autovacuum.sql
 *   - supabase/migrations/20261216163100_wave7c_messenger_threads_and_continuity_batch.sql
 *   - supabase/migrations/20261216194158_drop_invalid_cash_cluster_events_feeder_abandoned_stub.sql
 *
 * Invariants guarded:
 *   1. All 14 bounded-runtime hot-path partial/covering indexes are built
 *      CONCURRENTLY IF NOT EXISTS strictly before BEGIN;, verified
 *      indisvalid/indisready/indislive inside BEGIN; ... COMMIT;, and named in
 *      -- @live-proof:; 42 GB public.cash_cluster_events is never indexed inside
 *      the 600s default concurrent budget, and its invalid stub is dropped
 *      fail-closed during daily-maintenance.
 *   2. Scoped work_mem is pinned on the 4 serialized/analytical crons without
 *      altering their bodies, and all 19 touched/new functions pin exact
 *      pre/post-image MD5s and least-privilege ACLs.
 *   3. Both watched guards (fn_ca_cron_failure_watch and
 *      fn_ca_incident_escalation_tick) declare their redefinitions in the same
 *      transaction via fn_ca_declare_guard_redefinition(...).
 *   4. Cron batch-size tuning updates commands only via cron.alter_job (750 /
 *      2500 / 200) with zero schedule changes and zero cron-roster.tsv drift.
 *   5. Autovacuum & fillfactor tuning on all 13 tables never loosens existing
 *      stricter reloptions (ca_hand_facts vacuum_scale_factor=0.01,
 *      f06_hand_permits 0.0, ca_hand_player_stat 0.0).
 *   6. Messenger accounting threads & continuity read batching stays isolated
 *      in Migration 2 with zero dynamic EXECUTE outside GRANT/REVOKE and zero
 *      edits to protected visibility/correction functions or social_messages DDL.
 *   7. Both migrations pass install-budget, function-probe, security-lint, and
 *      hot-row-lock gates with zero findings.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { splitConcurrentPreamble } from '../scripts/ci/migration-concurrent-preamble.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { lintMigration } from '../scripts/ci/migration-security-lint.mjs';
import { findTournamentHotRowLockViolations } from '../scripts/ci/check-migration-hot-row-locks.mjs';
import { declaredProofs, proofIsRunnable } from '../scripts/ci/check-migrations-are-live.mjs';

const ROOT = resolve(__dirname, '..');
const MIG1_NAME = '20261216163000_wave7c_hotpath_indexes_crons_and_autovacuum.sql';
const MIG2_NAME = '20261216163100_wave7c_messenger_threads_and_continuity_batch.sql';
const MIG3_NAME = '20261216194158_drop_invalid_cash_cluster_events_feeder_abandoned_stub.sql';
const MIG1_SQL = readFileSync(join(ROOT, 'supabase/migrations', MIG1_NAME), 'utf8');
const MIG2_SQL = readFileSync(join(ROOT, 'supabase/migrations', MIG2_NAME), 'utf8');
const MIG3_SQL = readFileSync(join(ROOT, 'supabase/migrations', MIG3_NAME), 'utf8');

const EXPECTED_INDEXES = [
  'idx_hand_history_horse_only_created_id',
  'idx_tables_cluster_coalesce_open',
  'idx_cash_seat_moves_pending_to_table',
  'idx_cash_seat_moves_pending_game_expires',
  'idx_cash_seat_moves_done_player_to_exec',
  'idx_table_waitlist_notified_hold',
  'idx_table_pending_addons_table_unresolved',
  'idx_table_seats_active_table_stack_cover',
  'idx_tournaments_id_format_cover',
  'idx_tournament_players_winner_tourn',
  'idx_tournament_players_tournament_table_seat',
  'idx_tournament_obligations_open_tourn_user',
  'idx_tournament_bounty_obligations_unsettled',
  'idx_tournament_capacity_table_receipts_wake',
] as const;

describe('Wave 7C DB hot-path indexes, crons, bloat & messenger batching', () => {
  it('builds all 14 bounded-runtime hot-path indexes CONCURRENTLY before BEGIN and verifies indisvalid/indisready/indislive', () => {
    const split = splitConcurrentPreamble(MIG1_SQL);
    expect(split.ok, split.reason).toBe(true);
    expect(split.indexes).toHaveLength(14);

    const parsedNames = new Set(split.indexes.map((idx: { name: string }) => idx.name));
    expect(
      parsedNames.has('idx_cash_cluster_events_feeder_abandoned'),
      '42 GB cash_cluster_events must not be indexed inside the 600s default concurrent budget'
    ).toBe(false);
    for (const idx of EXPECTED_INDEXES) {
      expect(parsedNames.has(idx), `${idx} must be parsed in concurrent preamble`).toBe(true);
      expect(split.body, `${idx} must be verified inside BEGIN; ... COMMIT;`).toContain(idx);
    }

    expect(split.body).toContain('i.indisvalid AND i.indisready AND i.indislive');
    expect(split.body).not.toMatch(/\bCREATE\s+(?:UNIQUE\s+)?INDEX\b/i);

    const proofs = declaredProofs(MIG1_SQL);
    expect(proofs.length).toBeGreaterThanOrEqual(1);
    for (const p of proofs) {
      expect(proofIsRunnable(p)).toBe(true);
    }
    const joinedProof = proofs.join('\n');
    for (const idx of EXPECTED_INDEXES) {
      expect(joinedProof, `-- @live-proof: must assert ${idx}`).toContain(idx);
    }
    expect(joinedProof).not.toContain('idx_cash_cluster_events_feeder_abandoned');
  });

  it('drops the invalid cash_cluster_events stub fail-closed only inside daily-maintenance', () => {
    expect(MIG3_SQL).toMatch(/^-- @install-window: daily-maintenance$/m);
    expect(MIG3_SQL).toMatch(/^-- @locks: public\.cash_cluster_events$/m);
    expect(MIG3_SQL).toContain("SET LOCAL lock_timeout = '1s';");
    expect(MIG3_SQL).toContain("SET LOCAL statement_timeout = '5s';");
    expect(MIG3_SQL).toContain("to_regclass('public.cash_cluster_events_by_game')");
    expect(MIG3_SQL).toContain('IF v_rec.indisvalid THEN');
    expect(MIG3_SQL).toContain(
      'DROP INDEX IF EXISTS public.idx_cash_cluster_events_feeder_abandoned;'
    );

    const proofs = declaredProofs(MIG3_SQL);
    expect(proofs.length).toBeGreaterThanOrEqual(1);
    for (const p of proofs) {
      expect(proofIsRunnable(p)).toBe(true);
    }
  });

  it('scopes work_mem on the 4 serialized/analytical crons and tunes 3 cron batch sizes without altering schedules', () => {
    expect(MIG1_SQL).toMatch(
      /ALTER FUNCTION smarter_private\.weekly_union_books_due\(\)\s+SET work_mem = '128MB';/
    );
    expect(MIG1_SQL).toMatch(
      /ALTER FUNCTION public\.fn_union_settlement_cascade_due\(\)\s+SET work_mem = '128MB';/
    );
    expect(MIG1_SQL).toMatch(
      /ALTER FUNCTION public\.fn_ca_horse_exposure_watch\(timestamp with time zone, boolean\)\s+SET work_mem = '64MB';/
    );
    expect(MIG1_SQL).toMatch(
      /ALTER FUNCTION public\.fn_ca_free_buy_funding_watch\(\)\s+SET work_mem = '64MB';/
    );

    // Command-only cron.alter_job calls (no schedule := argument, no cron.schedule)
    expect(MIG1_SQL).not.toMatch(/\bcron\.schedule\s*\(/i);
    expect(MIG1_SQL).not.toMatch(/schedule\s*:=/i);
    expect(MIG1_SQL).toContain('fn_ca_prune_hand_fact_projection_receipts(750)');
    expect(MIG1_SQL).toContain('prune_horse_dealt_hole_cards(2500)');
    expect(MIG1_SQL).toContain('fn_ca_horse_claim_due(200)');
  });

  it('declares both watched guard redefinitions and obeys the tournament wake lock protocol', () => {
    expect(MIG1_SQL).toContain("'fn_ca_cron_failure_watch'");
    expect(MIG1_SQL).toContain("'fn_ca_incident_escalation_tick'");
    expect(MIG1_SQL).toContain('public.fn_ca_declare_guard_redefinition');

    // Wake pruner obeys tournament wake lock protocol + ON DELETE RESTRICT FK anti-join
    expect(MIG1_SQL).toContain("hashtextextended('ca:tournament-manager-wakes:v1:'");
    expect(MIG1_SQL).toContain('public.tournament_capacity_table_receipts');
    expect(MIG1_SQL).toContain('public.fn_ca_prune_tournament_manager_wakes');
  });

  it('preserves stricter existing reloptions on ca_hand_facts, f06_hand_permits, and ca_hand_player_stat', () => {
    const avStart = MIG1_SQL.indexOf('DO $tune_autovacuum$');
    const avEnd = MIG1_SQL.indexOf('END $tune_autovacuum$;');
    const avBlock = MIG1_SQL.slice(avStart, avEnd);

    const factsSlice = avBlock.slice(
      avBlock.indexOf('ALTER TABLE public.ca_hand_facts'),
      avBlock.indexOf('ALTER TABLE smarter_private.hand_continuations')
    );
    expect(factsSlice).toContain('autovacuum_vacuum_scale_factor = 0.01');
    expect(factsSlice).toContain('autovacuum_vacuum_insert_threshold = 5000');
    expect(factsSlice).not.toContain('autovacuum_vacuum_scale_factor = 0.02');

    const permitsSlice = avBlock.slice(
      avBlock.indexOf('ALTER TABLE smarter_private.f06_hand_permits'),
      avBlock.indexOf('ALTER TABLE public.hand_state_snapshots')
    );
    expect(permitsSlice).toContain('autovacuum_vacuum_insert_threshold = 5000');
    expect(permitsSlice).not.toContain('autovacuum_vacuum_scale_factor = 0.02');
    expect(permitsSlice).not.toContain('autovacuum_analyze_scale_factor = 0.02');

    const statSlice = avBlock.slice(avBlock.indexOf('ALTER TABLE public.ca_hand_player_stat'));
    expect(statSlice).toContain('fillfactor = 80');
    expect(statSlice).not.toContain('autovacuum_vacuum_scale_factor = 0.02');
    expect(statSlice).not.toContain('autovacuum_analyze_scale_factor = 0.01');
  });

  it('keeps messenger accounting batching free of dynamic EXECUTE and protected-function edits', () => {
    const noComments = MIG2_SQL.replace(/--[^\n]*/g, '');
    const noPriv = noComments.replace(/\b(?:GRANT|REVOKE)\b[^;]*;?/gi, '');
    expect(noPriv).not.toMatch(/\bEXECUTE\b/i);

    for (const forbidden of [
      'fn_messenger_message_visible_to',
      'fn_messenger_invoice_visible_to',
      'fn_accounting_correction_is_unverified',
      'fn_accounting_credit_change_contract_v1',
    ]) {
      expect(MIG2_SQL).not.toMatch(
        new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${forbidden}\\b`, 'i')
      );
    }

    expect(MIG2_SQL).toContain('WITH scoped AS MATERIALIZED');
    expect(MIG2_SQL).toContain('visible_convs AS MATERIALIZED');
    expect(MIG2_SQL).toContain("WHEN m.message_type = 'invoice'");
    expect(MIG2_SQL).toContain('Private Conversation Authority Unavailable');

    const proofs = declaredProofs(MIG2_SQL);
    expect(proofs.length).toBeGreaterThanOrEqual(1);
    for (const p of proofs) {
      expect(proofIsRunnable(p)).toBe(true);
    }
  });

  it('passes install-budget, function-probe, security-lint, hot-row-lock, and ASCII-dash checks on all three migrations', () => {
    for (const [name, sql] of [
      [MIG1_NAME, MIG1_SQL],
      [MIG2_NAME, MIG2_SQL],
      [MIG3_NAME, MIG3_SQL],
    ] as const) {
      expect(migrationCostRisks(name, sql), `${name} install budget risks`).toEqual([]);
      expect(missingProbes(sql), `${name} missing probes`).toEqual([]);
      expect(lintMigration(sql), `${name} security lint findings`).toEqual([]);
      expect(findTournamentHotRowLockViolations(sql, name), `${name} hot row locks`).toEqual([]);
      expect(sql, `${name} must not contain em-dash or en-dash`).not.toMatch(/[\u2013\u2014]/);
      expect(sql, `${name} must never touch supabase_realtime`).not.toMatch(
        /\bsupabase_realtime\b/i
      );
    }
  });
});
