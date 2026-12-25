/**
 * LAW: DATABASE CPU WAVE 2 - TRIGGER DEDUP, UNMARKED PRE-REQUEST FAST-PATH,
 *      INBOX LATERAL BOUND, CLUSTER ROLLUP, WORK_MEM & INDEX HYGIENE (2026-12-21)
 *
 * Registry: docs/laws.d/tests-database-cpu-wave2-hygiene.md
 *
 * Root causes closed by migrations 20261221124932, 20261221125043, and 20261221125211:
 *   1. Intra-transaction trigger fan-out (member_record / club_roster):
 *      fn_publish_club_roster ran a 3-way clubs/union_clubs UNION query before
 *      checking ca.roster_signaled_clubs, and fn_publish_member_record_user
 *      lacked NULL-user and ca.member_record_signaled_users deduplication,
 *      re-walking WITH RECURSIVE owners repeatedly inside multi-row transactions.
 *   2. Unconditional seat_cashout_receipts scan in fn_plo_lightning_post_human_demand
 *      plus unindexed tables.cluster_id foreign key (685M buffer hits across
 *      fn_cash_game_lobby, fn_plo_lightning_post_human_demand, and get_club_home).
 *   3. N-1 group participant row explosion + per-row cert-account evaluation +
 *      unconditional 6-table accounting delivery anti-join in fn_get_user_conversations,
 *      plus missing partial unread-count covering index on social_messages.
 *   4. Unconditional 1.5 KB request.headers::jsonb + request.jwt.claims::jsonb
 *      parsing on 21.6M unmarked PostgREST calls in smarter_private.fn_smarter_data_api_pre_request.
 *   5. Non-inlined fn_club_home_in_scope hiding B-tree club_id/union_id indexes
 *      + 1,000 correlated cluster subqueries in get_club_home; duplicate
 *      front-table/waitlist/must-move evaluations in fn_cash_game_lobby; full-club
 *      non-staff scans in fn_sync_club_staff_notice_group; empty-page JSONB
 *      citation unpacking in sp_prune_hand_history; unindexed bounty-only PKO
 *      tournaments scan (757 GB I/O); 89 GB temp-disk spills from 64MB/128MB
 *      analytical routines; top-of-hour (:00) cron collisions; ca_hand_facts
 *      fillfactor=100 blocking HOT updates; and prefix-redundant idx_pss_club_date.
 *
 * Permanent class guards enforced across migrations >= 20261221124932:
 *   - No redefinition of fn_publish_member_record_user / fn_publish_club_roster
 *     may drop transaction-local ca.member_record_signaled_users /
 *     ca.roster_signaled_clubs pre-query short-circuits.
 *   - No redefinition of fn_get_user_conversations may join
 *     social_conversation_participants without a non-group LATERAL LIMIT 1 bound.
 *   - No redefinition of smarter_private.fn_smarter_data_api_pre_request may
 *     unconditionally cast request.headers::jsonb on unmarked traffic.
 *   - No new FOREIGN KEY referencing ca_promo_profit_event_generations,
 *     cash_games, or accounting_notifications lands without a leading index in
 *     the same migration or `-- @fk-index-exists:`.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM CI module
import { findTournamentHotRowLockViolations } from '../scripts/ci/check-migration-hot-row-locks.mjs';
// @ts-expect-error plain ESM CI module
import { declaredProofs, proofIsRunnable } from '../scripts/ci/check-migrations-are-live.mjs';
// @ts-expect-error plain ESM CI module
import { findBannedDashLines } from '../scripts/ci/check-new-migration-law-invariants.mjs';
// @ts-expect-error plain ESM CI module
import { windowDeclaration, windowLocks } from '../scripts/ci/maintenance-window-migrations.mjs';
// @ts-expect-error plain ESM CI module
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
// @ts-expect-error plain ESM CI module
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
// @ts-expect-error plain ESM CI module
import { lintMigration } from '../scripts/ci/migration-security-lint.mjs';
// @ts-expect-error plain ESM CI module
import { replacesMd5Pins } from '../scripts/ci/migration-stale-pins.mjs';
// @ts-expect-error plain ESM CI module
import { tableSizeAndLockFindings } from '../scripts/ci/migration-table-size-and-lock-guard.mjs';
// @ts-expect-error plain ESM CI module
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';

const ROOT = join(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase', 'migrations');
const ENFORCE_FROM = '20261221124932';

const MIG_W2_A = '20261221124932_cpu_wave2_hot_indexes_triggers_rpcs_and_work_mem.sql';
const MIG_W2_B = '20261221125043_cpu_wave2_messenger_unread_and_push_fk_indexes.sql';
const MIG_W2_C = '20261221125211_cpu_wave2_drop_redundant_pss_index_in_maintenance.sql';

function stripComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

function extractFnBodies(cleaned: string, fnPattern: string): string[] {
  const re = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${fnPattern}\\s*\\([\\s\\S]*?AS\\s+(\\$(?:[A-Za-z_][A-Za-z0-9_]*)?\\$)([\\s\\S]*?)\\1`,
    'gi'
  );
  return [...cleaned.matchAll(re)].map((m) => m[2]);
}

export function findWave2RoutineRegressionViolations(sql: string): string[] {
  const cleaned = stripComments(sql);
  const hits: string[] = [];

  for (const body of extractFnBodies(cleaned, '(?:public\\.)?fn_publish_member_record_user')) {
    if (!/ca\.member_record_signaled_users/i.test(body)) {
      hits.push(
        'fn_publish_member_record_user drops ca.member_record_signaled_users intra-tx dedup'
      );
    }
  }
  for (const body of extractFnBodies(cleaned, '(?:public\\.)?fn_publish_club_roster')) {
    const unionPos = body.search(/\bUNION\s+SELECT\b/i);
    const guardPos = body.search(/IF\s+sent\s*\?\s*p_club::text\s+THEN\s+RETURN/i);
    if (guardPos === -1 || (unionPos !== -1 && guardPos > unionPos)) {
      hits.push(
        'fn_publish_club_roster omits pre-query `IF sent ? p_club::text THEN RETURN` guard'
      );
    }
  }
  for (const body of extractFnBodies(cleaned, '(?:public\\.)?fn_get_user_conversations')) {
    if (
      !/LEFT\s+JOIN\s+LATERAL[\s\S]*?social_conversation_participants[\s\S]*?LIMIT\s+1/i.test(body)
    ) {
      hits.push(
        'fn_get_user_conversations drops LATERAL LIMIT 1 counterpart join (causes N-1 group row explosion)'
      );
    }
  }
  for (const body of extractFnBodies(
    cleaned,
    'smarter_private\\.fn_smarter_data_api_pre_request'
  )) {
    if (!/position\(\s*'x-smarter-'\s+in\s+lower\(\s*v_raw_headers\s*\)\s*\)/i.test(body)) {
      hits.push('fn_smarter_data_api_pre_request drops unmarked header JSONB fast-skip');
    }
  }
  return hits;
}

import { scanUnindexedParentFks } from './helpers/sqlCpuHygieneParsers';

export function findUnindexedWave2ParentFkViolations(sql: string): string[] {
  return scanUnindexedParentFks(sql, [
    'cash_games',
    'ca_promo_profit_event_generations',
    'accounting_notifications',
  ]);
}

describe('LAW: Supabase CPU Wave 2 - triggers, pre-request hook, RPCs, work_mem & index hygiene', () => {
  const sqlA = readFileSync(join(MIG_DIR, MIG_W2_A), 'utf8');
  const sqlB = readFileSync(join(MIG_DIR, MIG_W2_B), 'utf8');
  const sqlC = readFileSync(join(MIG_DIR, MIG_W2_C), 'utf8');

  it('static regression detectors reject pre-Wave-2 anti-patterns and accept Wave 2 implementations', () => {
    expect(
      findWave2RoutineRegressionViolations(
        `CREATE OR REPLACE FUNCTION public.fn_publish_member_record_user(p_user uuid) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN RETURN; END $f$;`
      )
    ).toHaveLength(1);
    expect(
      findWave2RoutineRegressionViolations(
        `CREATE OR REPLACE FUNCTION public.fn_get_user_conversations(p_user_id uuid) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN PERFORM 1 FROM social_conversations c LEFT JOIN social_conversation_participants op ON op.conversation_id = c.id; END $f$;`
      )
    ).toHaveLength(1);
    expect(
      findUnindexedWave2ParentFkViolations(
        `ALTER TABLE public.tables ADD CONSTRAINT tables_cluster_fk FOREIGN KEY (cluster_id) REFERENCES public.cash_games(id);`
      )
    ).toHaveLength(1);
    expect(findWave2RoutineRegressionViolations(sqlA)).toEqual([]);
  });

  it('Wave 2 ordinary migrations (20261221124932 & 20261221125043) pass all static CI gates and keep Stage-B pre-request sealed', () => {
    expect(sqlA).not.toContain('FUNCTION smarter_private.fn_smarter_data_api_pre_request');
    for (const [file, sql, expectedPins] of [
      [MIG_W2_A, sqlA, 7],
      [MIG_W2_B, sqlB, 0],
    ] as const) {
      expect(migrationTransactionShape(file, sql), file).toMatchObject({ ok: true });
      expect(migrationCostRisks(file, sql), file).toEqual([]);
      expect(missingProbes(file, sql), file).toEqual([]);
      expect(lintMigration(sql, file), file).toEqual([]);
      expect(findBannedDashLines(sql), file).toEqual([]);
      expect(findTournamentHotRowLockViolations(sql), file).toEqual([]);
      expect(
        tableSizeAndLockFindings(
          file,
          sql,
          new Map([
            ['public.ca_hand_facts', 8017937],
            ['public.tournaments', 200694],
            ['public.club_wallet_transactions', 197709],
            ['public.tables', 88751],
            ['public.push_outbox', 22194],
            ['public.social_messages', 8853],
          ])
        ),
        file
      ).toEqual([]);
      expect(replacesMd5Pins(sql), file).toHaveLength(expectedPins);
      const proofs = declaredProofs(sql);
      expect(proofs, file).toHaveLength(1);
      expect(proofs.every(proofIsRunnable), file).toBe(true);
    }
  });

  it('Wave 2 maintenance migration (20261221125211) declares daily-maintenance + @locks and passes all static gates', () => {
    expect(windowDeclaration(sqlC)).toBe('daily-maintenance');
    expect(windowLocks(sqlC)).toEqual(['public.player_stats_snapshots']);
    expect(migrationTransactionShape(MIG_W2_C, sqlC)).toMatchObject({ ok: true });
    expect(migrationCostRisks(MIG_W2_C, sqlC)).toEqual([]);
    expect(lintMigration(sqlC, MIG_W2_C)).toEqual([]);
    expect(findBannedDashLines(sqlC)).toEqual([]);
    const proofs = declaredProofs(sqlC);
    expect(proofs).toHaveLength(1);
    expect(proofs.every(proofIsRunnable)).toBe(true);
  });

  it('every migration >= 20261221124932 obeys all Wave 2 CPU class guards', () => {
    const files = readdirSync(MIG_DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= ENFORCE_FROM)
      .sort();
    expect(files).toContain(MIG_W2_A);
    expect(files).toContain(MIG_W2_B);
    expect(files).toContain(MIG_W2_C);

    for (const file of files) {
      const sql = readFileSync(join(MIG_DIR, file), 'utf8');
      expect(findWave2RoutineRegressionViolations(sql), file).toEqual([]);
      expect(findUnindexedWave2ParentFkViolations(sql), file).toEqual([]);
    }
  });

  it('executes native PostgreSQL 17 fails-before / passes-after harness cleanly', () => {
    const res = spawnSync(
      'python3',
      ['-B', join(ROOT, 'scripts/ci/test-database-cpu-wave2-hygiene.py')],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 120_000,
      }
    );
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
  });
});
