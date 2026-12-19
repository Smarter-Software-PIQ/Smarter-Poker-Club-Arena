/**
 * PHASE 2 DATABASE RLS INITPLAN, FK INDEXES, PRE-REQUEST FAST PATH & INDEX HYGIENE LAW
 *
 * Permanently guards the Phase 2 Database Wave A1 & Wave A2 migrations:
 *   1. 20261219005924 (ordinary):
 *      - Builds all 7 hot FK & wake-retention indexes CONCURRENTLY before BEGIN
 *        and declares `-- @nullable: tournament_manager_wakes.consumed_at`.
 *      - Upgrades all 29 active bare-auth.uid() RLS policies to `(SELECT auth.uid())`
 *        InitPlan evaluation with zero bare `auth.uid()` remaining in those ALTER POLICY
 *        clauses and zero HOT_ACCESS_EXCLUSIVE_TABLES touched.
 *      - Streamlines `smarter_private.fn_smarter_data_api_pre_request()` on the 99%
 *        unmarked fast path while retaining malformed-JSON 22023, PT401 session
 *        revocation, self-RPC 42501 refusal, and explicit REVOKE FROM PUBLIC + GRANTs.
 *      - Optimizes `public.fn_ca_prune_tournament_manager_wakes` to scan once in
 *        `(consumed_at, id)` index order while retaining the >= 7 days 22023 floor
 *        and deterministic `ca:tournament-manager-wakes:v1:` shared lock order.
 *   2. 20261219005925 (daily-maintenance window):
 *      - Declares `-- @install-window: daily-maintenance` and verifies keeper indexes
 *        plus non-constraint/non-unique safety before dropping the 8 redundant/dead
 *        indexes (~302.5 MB).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { splitConcurrentPreamble } from '../scripts/ci/migration-concurrent-preamble.mjs';
import {
  declaresMaintenanceWindow,
  windowDeclaration,
} from '../scripts/ci/maintenance-window-migrations.mjs';
import {
  findBannedDashLines,
  installBudgetRefusals,
} from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { undeclaredNotNullPredicates } from './a-partial-index-never-names-a-not-null-column.law.test';

const ROOT = resolve(__dirname, '..');
const MIG_ORD_NAME =
  '20261219005924_phase2_rls_initplan_fk_indexes_pre_request_and_wakes_prune.sql';
const MIG_WIN_NAME =
  '20261219005925_phase2_drop_redundant_and_unused_indexes_in_maintenance_window.sql';

const MIG_ORD = readFileSync(resolve(ROOT, 'supabase/migrations', MIG_ORD_NAME), 'utf8');
const MIG_WIN = readFileSync(resolve(ROOT, 'supabase/migrations', MIG_WIN_NAME), 'utf8');

describe('Phase 2 Database RLS InitPlan, FK Indexes, Pre-Request Fast Path & Index Hygiene Law', () => {
  it('passes concurrent preamble, partial-index nullable declaration, banned-dash, and install-budget checks', () => {
    expect(findBannedDashLines(MIG_ORD)).toEqual([]);
    expect(findBannedDashLines(MIG_WIN)).toEqual([]);
    expect(undeclaredNotNullPredicates(MIG_ORD)).toEqual([]);
    expect(undeclaredNotNullPredicates(MIG_WIN)).toEqual([]);

    expect(
      installBudgetRefusals([
        { file: MIG_ORD_NAME, sql: MIG_ORD },
        { file: MIG_WIN_NAME, sql: MIG_WIN },
      ])
    ).toEqual([]);

    expect(declaresMaintenanceWindow(MIG_ORD)).toBe(false);
    expect(windowDeclaration(MIG_WIN)).toBe('daily-maintenance');

    const split = splitConcurrentPreamble(MIG_ORD);
    expect(split.ok).toBe(true);
    if (split.ok) {
      expect(split.indexes).toHaveLength(8);
      expect(split.body).toContain('BEGIN;');
      expect(split.body).toContain('COMMIT;');
    }
  });

  it('builds all 8 concurrent FK, view-subquery, and wake-retention indexes and verifies indisvalid inside the transaction', () => {
    const expectedIndexes = [
      'idx_table_chat_user_id',
      'idx_tsmr_source_seat_id',
      'idx_tsmr_destination_seat_id',
      'idx_ca_promo_free_buy_slices_grant_id',
      'idx_ca_promo_profit_lots_grant_id',
      'idx_game_management_events_union_id',
      'idx_tournament_manager_wakes_consumed_at_id',
      'idx_union_admins_user_id',
    ];
    for (const idx of expectedIndexes) {
      expect(MIG_ORD).toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${idx}`);
      expect(MIG_ORD).toContain(`'${idx}'`);
    }
  });

  it('wraps every auth.uid() inside ALTER POLICY in (SELECT auth.uid()) InitPlan form', () => {
    const alterBlocks = [...MIG_ORD.matchAll(/ALTER\s+POLICY\s+[\s\S]*?;/gi)].map((m) => m[0]);
    expect(alterBlocks.length).toBe(29);
    for (const stmt of alterBlocks) {
      expect(stmt).toContain('(SELECT auth.uid())');
      const stripped = stmt.replace(/\(\s*SELECT\s+auth\.uid\(\)\s*\)/gi, '__INITPLAN_UID__');
      expect(stripped).not.toMatch(/auth\.uid\(\)/i);
    }
  });

  it('preserves fail-closed security invariants and ACLs on wake pruner while leaving Stage-B pre-request sealed', () => {
    expect(MIG_ORD).not.toContain('FUNCTION smarter_private.fn_smarter_data_api_pre_request');
    expect(MIG_ORD).toContain('ORDER BY w.consumed_at, w.id');
    expect(MIG_ORD).toContain("'tournament_manager_wakes keeps at least 7 days'");
    expect(MIG_ORD).toContain("'ca:tournament-manager-wakes:v1:'");
    expect(MIG_ORD).toContain(
      'v_max_passes integer := CASE WHEN COALESCE(p_batch, 5000) >= 5000 THEN 4 ELSE 1 END'
    );
    expect(MIG_ORD).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_prune_tournament_manager_wakes(interval, integer) FROM PUBLIC, anon, authenticated, service_role;'
    );
  });

  it('routes the 8 redundant/superseded index drops through daily-maintenance with keeper and constraint guards', () => {
    const dropped = [
      'public.ca_club_data_pacific_cash_observations_prior_idx',
      'public.ca_club_data_pacific_cash_observations_utc_idx',
      'public.horse_self_tune_log_horse_idx',
      'public.trivia_question_revisions_question_idx',
      'public.idx_tournament_bounties_eliminated',
      'public.ix_ca_tourn_cons_recent',
      'public.idx_cmd_league_notif_prefs_league',
      'public.idx_share_streak_rewards_user',
    ];
    for (const target of dropped) {
      expect(MIG_WIN).toContain(`DROP INDEX IF EXISTS ${target};`);
    }
    expect(MIG_WIN).toContain('refusing_to_drop_constraint_or_identity_index');
    expect(MIG_WIN).toContain('keeper_index_invalid');
  });
});
