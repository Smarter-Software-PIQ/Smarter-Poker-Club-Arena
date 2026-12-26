/**
 * LAW: A SEAT-PATH INDEX IS DROPPED ONLY WHILE IT IS STILL UNREAD
 * (2026-12-17, lane seat-write-cold-pages).
 *
 * Registry: docs/laws.d/tests-a-seat-path-index-is-dropped-only-while-still-unread.md
 *
 * 20261217154016 drops two indexes that no query read in seventy-four days
 * (two postmaster lives of public.index_usage_snapshots). The measurement and
 * the install are hours apart, and public.tables is the parent every seat
 * write looks up, so the file itself must refuse when what was measured is no
 * longer true. This pins, from the file:
 *   - it is a window migration that names public.tables, in one transaction;
 *   - before either DROP it refuses on a scan, on a changed definition, on a
 *     unique, primary, replica-identity or constraint index, and on a missing
 *     fallback index;
 *   - it drops exactly the two measured indexes and nothing else;
 *   - it never names an index that had a scan, that a law pins, or that
 *     20261212204344 kept.
 * See docs/changelog/2026-12-17-seat-write-cold-pages.md.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  declaresMaintenanceWindow,
  validateWindowMigration,
} from '../scripts/ci/maintenance-window-migrations.mjs';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { findBannedDashLines } from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { namingProblems } from '../scripts/ci/check-new-migration-version-collisions.mjs';

const ROOT = resolve(__dirname, '..');
const FILE = '20261217154016_two_indexes_no_query_has_read_in_seventy_days_are_dropped.sql';
const sql = readFileSync(resolve(ROOT, 'supabase/migrations', FILE), 'utf8');
const code = sql.replace(/--[^\n]*/g, '');
// The statements alone: string literals (the measured definitions, refusal
// texts) are blanked so a word inside them is not counted as SQL.
const statements = code.replace(/'(?:[^']|'')*'/g, "''");

const DROPPED = ['idx_tables_live_by_club', 'ca_club_data_pacific_cash_records_day_idx'];

// Read at least once in one of the two measured postmaster lives, pinned by a
// law or a plan assertion, or kept by 20261212204344. None may be dropped here.
const NEVER_DROPPED_HERE = [
  'idx_tables_club_id',
  'idx_tables_platform_open',
  'idx_tables_open_by_club',
  'idx_tables_club_open',
  'idx_tables_club_activity_live',
  'idx_table_seats_horse_id',
  'idx_table_seats_user',
  'idx_hand_history_horse_legacy_context',
  'idx_tournament_payouts_paid_money',
  'union_pnl_inventory_events_players_observed',
  'union_pnl_inventory_identity',
  'ca_club_data_pacific_cash_observations_read_idx',
  'ca_club_data_pacific_cash_records_source_idx',
  'ca_club_data_pacific_cash_records_window_idx',
  'idx_rake_attributions_union_gap_record_player',
  'union_pnl_cash_outcomes_shape_gate_window',
  'idx_rake_records_union_gap_hand_window',
  'idx_managed_game_contract_versions_hash',
];

describe('a seat-path index is dropped only while it is still unread', () => {
  it('is a single-transaction window migration that names the hot parent', () => {
    expect(namingProblems(FILE)).toEqual([]);
    expect(migrationTransactionShape(FILE, sql).ok).toBe(true);
    expect(findBannedDashLines(sql)).toEqual([]);
    expect(declaresMaintenanceWindow(sql)).toBe(true);
    expect(validateWindowMigration(FILE, sql, { preamble: [] })).toBe(true);
    expect(sql).toMatch(/^-- @locks: public\.tables$/m);
    expect(sql).toMatch(/^-- @live-proof: .+/m);
    expect(code).not.toMatch(/CONCURRENTLY/i);
    expect(code).not.toMatch(/\bREINDEX\b/i);
    expect(code).not.toMatch(/SET\s+(LOCAL\s+)?(lock_timeout|statement_timeout)/i);
  });

  it('refuses before either drop when what was measured is no longer true', () => {
    const firstDrop = code.indexOf('DROP INDEX');
    expect(firstDrop).toBeGreaterThan(0);
    for (const guard of [
      's.idx_scan > 0',
      'seat_path_dead_index_now_used',
      'pg_get_indexdef(v_target) IS DISTINCT FROM v_def',
      'seat_path_dead_index_changed',
      'i.indisunique OR i.indisprimary OR i.indisreplident',
      'c.conindid = v_target',
      'seat_path_dead_index_backs_constraint',
      'seat_path_dead_index_fallback_missing',
    ]) {
      const at = code.indexOf(guard);
      expect(at, guard).toBeGreaterThan(0);
      expect(at, guard).toBeLessThan(firstDrop);
    }
    // The definitions it compares are the ones that were measured.
    expect(code).toContain(
      "ON public.tables USING btree (club_id) WHERE ((tournament_id IS NULL) AND (is_deleted IS NOT TRUE) AND (status <> ALL (ARRAY[''closed''::text, ''deleted''::text])))"
    );
    expect(code).toContain(
      'ON public.ca_club_data_pacific_cash_records USING btree (utc_day, rake_record_id)'
    );
  });

  it('drops exactly the two measured indexes and nothing else', () => {
    const drops = [...code.matchAll(/DROP\s+INDEX\s+IF\s+EXISTS\s+public\.([a-z_0-9]+)\s*;/gi)].map(
      (m) => m[1]
    );
    expect(drops.sort()).toEqual([...DROPPED].sort());
    expect(statements.match(/\bDROP\b/gi)?.length).toBe(2);
    expect(statements).not.toMatch(/\b(DELETE|TRUNCATE|UPDATE|INSERT|ALTER|CREATE)\b/i);
  });

  it('never drops an index that was read, is pinned, or was kept on purpose', () => {
    for (const name of NEVER_DROPPED_HERE) {
      expect(code, name).not.toMatch(new RegExp(`DROP\\s+INDEX[^;]*\\b${name}\\b`, 'i'));
    }
  });
});
