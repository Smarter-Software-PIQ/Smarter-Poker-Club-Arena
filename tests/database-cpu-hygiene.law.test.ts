/**
 * LAW: DATABASE CPU, CATALOG, RLS INITPLAN, FK INDEX, AND TOAST HYGIENE (2026-12-19)
 *
 * Registry: docs/laws.d/tests-database-cpu-hygiene.md
 *
 * Root causes closed by migrations 20261219151642 and 20261219152450:
 *   1. Sub-minute catalog DDL churn (PR #8994): fn_ca_table_stall_watch_ingest
 *      executed CREATE TEMP TABLE IF NOT EXISTS stall_sample ... ON COMMIT DROP
 *      every 10 seconds (8,640 times/day, 2.74% of total DB CPU), thrashing
 *      pg_class, pg_attribute, pg_type, and pg_depend.
 *   2. Duplicate expensive signature evaluation (PRs #11781 / #11842):
 *      sp_ca_promo_profit_hourly_sweep evaluated fn_ca_promo_fee_state_signature
 *      twice per row (WHERE + ORDER BY) without short-circuiting expired cache rows.
 *   3. Redundant accounting delivery re-probes (PRs #13631 / #13654):
 *      fn_messenger_accounting_threads re-queried accounting_invoice_deliveries
 *      twice per message inside its newest-first walk and lacked a partial
 *      (conversation_id, created_at DESC, id DESC) index on social_messages,
 *      plus accounting_conversations lacked sender_id/recipient_id-leading indexes.
 *   4. Unindexed child foreign keys to tournaments and profiles: parent DELETEs
 *      in fn_ca_retire_welcome_certification_club forced 1.61 TB (201M blocks)
 *      of sequential heap scans across rake_records, tournaments, tables,
 *      tournament_refund_entitlements, chip_transactions, and action_audit_logs.
 *   5. Volatile RLS helper & bare auth.uid() policies (PR #7605, 20261003140226,
 *      20261205234135): is_club_admin(uuid) omitted STABLE and 2 public RLS
 *      policies evaluated bare auth.uid() per row.
 *   6. Redundant write-amplifying B-tree indexes (~1.96 GB) and pglz TOAST
 *      compression across 7 high-churn gameplay/solver tables.
 *
 * Permanent class guards enforced on every migration >= 20261219151642:
 *   - No routine body creates a temporary table without `-- @temp-table-ok: <reason >= 20 chars>`.
 *   - No CREATE POLICY / ALTER POLICY uses bare auth.uid()/auth.role()/auth.jwt()
 *     outside an InitPlan `(SELECT auth.uid())`.
 *   - No RLS predicate helper `(fn_)?(is|can|ca_can)_*` omits STABLE/IMMUTABLE
 *     without `-- @volatile-helper-ok: <reason >= 20 chars>`.
 *   - No new FOREIGN KEY referencing public.(clubs|profiles|tournaments|tables|hand_history)
 *     lands without a leading index in the same migration or `-- @fk-index-exists: <reason>`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
const ENFORCE_FROM = '20261219151642';

const MIG_5A_FILE = '20261219151642_cpu_hot_fk_messenger_indexes_stall_watch_and_roster_view.sql';
const MIG_5B_FILE = '20261219152450_cpu_drop_redundant_indexes_and_lz4_toast_in_maintenance.sql';
const MIG_5C_FILE = '20261219192232_social_messages_conv_live_newest_index.sql';

function stripSqlLineAndBlockComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

export function findTempTableInRoutineViolations(sql: string): string[] {
  if (/^--\s*@temp-table-ok:\s*\S.{19,}/m.test(sql)) return [];
  const cleaned = stripSqlLineAndBlockComments(sql);
  const hits: string[] = [];
  const routineRe =
    /CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+([A-Za-z0-9_."]+)\s*\([\s\S]*?(\$[A-Za-z0-9_]*\$)([\s\S]*?)\2/gi;
  for (const m of cleaned.matchAll(routineRe)) {
    const fnName = m[1];
    const body = m[3];
    if (/\bCREATE\s+TEMP(?:ORARY)?\s+TABLE\b/i.test(body)) {
      hits.push(`${fnName}: contains CREATE TEMP TABLE inside routine body`);
    }
  }
  return hits;
}

export function findBareAuthInPolicyViolations(sql: string): string[] {
  const cleaned = stripSqlLineAndBlockComments(sql);
  const hits: string[] = [];
  const policyRe =
    /\b(?:CREATE|ALTER)\s+POLICY\s+("?[A-Za-z0-9_]+"?)\s+ON\s+([A-Za-z0-9_."]+)([\s\S]*?);/gi;
  for (const m of cleaned.matchAll(policyRe)) {
    const polName = m[1];
    const tblName = m[2];
    const clause = m[3];
    // Strip valid InitPlan wrappers: (SELECT auth.uid() [AS ...])
    const withoutInitPlan = clause.replace(
      /\(\s*SELECT\s+auth\.(?:uid|role|jwt)\s*\(\s*\)(?:\s+AS\s+[A-Za-z0-9_"]+)?\s*\)/gi,
      '__INITPLAN_AUTH__'
    );
    if (/\bauth\.(?:uid|role|jwt)\s*\(\s*\)/i.test(withoutInitPlan)) {
      hits.push(`${tblName}.${polName}: bare auth.uid()/role()/jwt() without (SELECT auth.*())`);
    }
  }
  return hits;
}

export function findVolatilePredicateHelperViolations(sql: string): string[] {
  if (/^--\s*@volatile-helper-ok:\s*\S.{19,}/m.test(sql)) return [];
  const cleaned = stripSqlLineAndBlockComments(sql);
  const hits: string[] = [];
  const helperRe =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+((?:public\.)?(?:fn_)?(?:is|can|ca_can)_[a-z0-9_]+)\s*\([^;]*?\)\s*RETURNS\s+boolean([\s\S]*?)\$[A-Za-z0-9_]*\$/gi;
  for (const m of cleaned.matchAll(helperRe)) {
    const fnName = m[1];
    const header = m[2];
    if (!/\b(?:STABLE|IMMUTABLE)\b/i.test(header)) {
      hits.push(`${fnName}: boolean predicate helper omits STABLE/IMMUTABLE`);
    }
  }
  return hits;
}

export function findUnindexedHotParentFkViolations(sql: string): string[] {
  if (/^--\s*@fk-index-exists:\s*\S.{9,}/m.test(sql)) return [];
  const cleaned = stripSqlLineAndBlockComments(sql);
  const hits: string[] = [];

  // Collect all leading indexed columns declared in this migration: table -> Set<firstCol>
  const indexed = new Map<string, Set<string>>();
  const addIdx = (tbl: string, col: string) => {
    const key = tbl
      .replace(/^public\./i, '')
      .replace(/"/g, '')
      .toLowerCase();
    const c = col.replace(/"/g, '').trim().split(/\s+/)[0].toLowerCase();
    if (!indexed.has(key)) indexed.set(key, new Set());
    indexed.get(key)!.add(c);
  };

  const createIdxRe =
    /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?[A-Za-z0-9_"]+\s+ON\s+(?:ONLY\s+)?([A-Za-z0-9_."]+)\s*(?:USING\s+\w+\s*)?\(\s*([A-Za-z0-9_"]+)/gi;
  for (const m of cleaned.matchAll(createIdxRe)) {
    addIdx(m[1], m[2]);
  }

  // Check ALTER TABLE <child> ADD CONSTRAINT ... FOREIGN KEY (<col>) REFERENCES public.(clubs|profiles|tournaments|tables|hand_history)
  const alterFkRe =
    /ALTER\s+TABLE\s+(?:ONLY\s+)?([A-Za-z0-9_."]+)[\s\S]*?FOREIGN\s+KEY\s*\(\s*([A-Za-z0-9_"]+)\s*\)\s*REFERENCES\s+(?:public\.)?(clubs|profiles|tournaments|tables|hand_history)\b/gi;
  for (const m of cleaned.matchAll(alterFkRe)) {
    const child = m[1]
      .replace(/^public\./i, '')
      .replace(/"/g, '')
      .toLowerCase();
    const col = m[2].replace(/"/g, '').toLowerCase();
    const parent = m[3].toLowerCase();
    if (!indexed.get(child)?.has(col)) {
      hits.push(`${child}.${col} -> ${parent}: missing leading index in migration`);
    }
  }
  return hits;
}

describe('LAW: Supabase CPU, catalog, RLS InitPlan, FK index, and TOAST hygiene', () => {
  const sql5a = readFileSync(join(MIG_DIR, MIG_5A_FILE), 'utf8');
  const sql5b = readFileSync(join(MIG_DIR, MIG_5B_FILE), 'utf8');
  const sql5c = readFileSync(join(MIG_DIR, MIG_5C_FILE), 'utf8');

  it('detector helpers reject pre-fix anti-patterns and accept hardened replacements', () => {
    expect(
      findTempTableInRoutineViolations(
        `CREATE OR REPLACE FUNCTION public.fn_bad() RETURNS void LANGUAGE plpgsql AS $f$ BEGIN CREATE TEMP TABLE IF NOT EXISTS t (id int) ON COMMIT DROP; END $f$;`
      )
    ).toHaveLength(1);

    expect(
      findBareAuthInPolicyViolations(
        `CREATE POLICY p_bad ON public.some_table USING (user_id = auth.uid());`
      )
    ).toHaveLength(1);
    expect(
      findBareAuthInPolicyViolations(
        `ALTER POLICY p_good ON public.some_table USING (user_id = (SELECT auth.uid()));`
      )
    ).toEqual([]);

    expect(
      findVolatilePredicateHelperViolations(
        `CREATE OR REPLACE FUNCTION public.is_club_admin(p uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER AS $f$ BEGIN RETURN false; END $f$;`
      )
    ).toHaveLength(1);
    expect(
      findVolatilePredicateHelperViolations(
        `CREATE OR REPLACE FUNCTION public.is_club_admin(p uuid) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER AS $f$ BEGIN RETURN false; END $f$;`
      )
    ).toEqual([]);

    expect(
      findUnindexedHotParentFkViolations(
        `ALTER TABLE public.child_events ADD CONSTRAINT child_events_tourn_fk FOREIGN KEY (tournament_id) REFERENCES public.tournaments(id);`
      )
    ).toHaveLength(1);
    expect(
      findUnindexedHotParentFkViolations(
        `ALTER TABLE public.child_events ADD CONSTRAINT child_events_tourn_fk FOREIGN KEY (tournament_id) REFERENCES public.tournaments(id);
         CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_child_events_tourn ON public.child_events (tournament_id);`
      )
    ).toEqual([]);
  });

  it('Migration 5A (20261219151642) passes all static shape, lock, probe, security, and live-proof gates', () => {
    expect(migrationTransactionShape(MIG_5A_FILE, sql5a)).toMatchObject({ ok: true });
    expect(migrationCostRisks(MIG_5A_FILE, sql5a)).toEqual([]);
    expect(missingProbes(MIG_5A_FILE, sql5a)).toEqual([]);
    expect(lintMigration(sql5a, MIG_5A_FILE)).toEqual([]);
    expect(findBannedDashLines(sql5a)).toEqual([]);
    expect(findTournamentHotRowLockViolations(sql5a)).toEqual([]);
    expect(
      tableSizeAndLockFindings(
        MIG_5A_FILE,
        sql5a,
        new Map([
          ['public.rake_records', 808418],
          ['public.tournaments', 200694],
          ['public.tables', 88530],
          ['public.ca_hand_facts', 7957599],
        ])
      )
    ).toEqual([]);
    expect(replacesMd5Pins(sql5a)).toHaveLength(4);
    const proofs = declaredProofs(sql5a);
    expect(proofs).toHaveLength(1);
    expect(proofs.every(proofIsRunnable)).toBe(true);
  });

  it('Migration 5B (20261219152450) declares daily-maintenance window + @locks and passes all static gates', () => {
    expect(windowDeclaration(sql5b)).toBe('daily-maintenance');
    expect(windowLocks(sql5b)).toEqual([
      'public.solved_spots_gold',
      'public.rake_attributions',
      'public.chip_ledger',
      'public.agent_commission_settlements',
      'public.hand_history',
      'public.hand_atomic_commits',
      'public.hand_state_snapshots',
      'public.horse_adaptive_observation_batches',
      'smarter_private.hand_submissions',
      'smarter_private.hand_continuations',
    ]);
    expect(migrationTransactionShape(MIG_5B_FILE, sql5b)).toMatchObject({ ok: true });
    expect(migrationCostRisks(MIG_5B_FILE, sql5b)).toEqual([]);
    expect(missingProbes(MIG_5B_FILE, sql5b)).toEqual([]);
    expect(lintMigration(sql5b, MIG_5B_FILE)).toEqual([]);
    expect(findBannedDashLines(sql5b)).toEqual([]);
    const proofs = declaredProofs(sql5b);
    expect(proofs).toHaveLength(1);
    expect(proofs.every(proofIsRunnable)).toBe(true);
  });

  it('Migration 5C (20261219192232) passes all static shape, lock, probe, security, and live-proof gates', () => {
    expect(migrationTransactionShape(MIG_5C_FILE, sql5c)).toMatchObject({ ok: true });
    expect(migrationCostRisks(MIG_5C_FILE, sql5c)).toEqual([]);
    expect(missingProbes(MIG_5C_FILE, sql5c)).toEqual([]);
    expect(lintMigration(sql5c, MIG_5C_FILE)).toEqual([]);
    expect(findBannedDashLines(sql5c)).toEqual([]);
    const proofs = declaredProofs(sql5c);
    expect(proofs).toHaveLength(1);
    expect(proofs.every(proofIsRunnable)).toBe(true);
  });

  it('every migration from 20261219151642 forward obeys all 4 permanent CPU hygiene class guards', () => {
    const files = readdirSync(MIG_DIR)
      .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f.slice(0, 14) >= ENFORCE_FROM)
      .sort();
    expect(files.length).toBeGreaterThanOrEqual(2);

    const violations: string[] = [];
    for (const f of files) {
      const sql = readFileSync(join(MIG_DIR, f), 'utf8');
      for (const v of findTempTableInRoutineViolations(sql)) violations.push(`${f}: ${v}`);
      for (const v of findBareAuthInPolicyViolations(sql)) violations.push(`${f}: ${v}`);
      for (const v of findVolatilePredicateHelperViolations(sql)) violations.push(`${f}: ${v}`);
      for (const v of findUnindexedHotParentFkViolations(sql)) violations.push(`${f}: ${v}`);
    }
    expect(violations).toEqual([]);
  });

  it('proves fails-before and passes-after on native PostgreSQL 17 when pg_ctl is installed', () => {
    const pgCandidates = [
      '/opt/homebrew/opt/postgresql@17/bin/pg_ctl',
      '/usr/local/opt/postgresql@17/bin/pg_ctl',
      '/usr/lib/postgresql/17/bin/pg_ctl',
    ];
    const hasPg17 =
      pgCandidates.some((p) => existsSync(p)) ||
      spawnSync('which', ['pg_ctl'], { encoding: 'utf8' }).status === 0;

    if (!hasPg17) return;

    const res = spawnSync(
      'python3',
      [join(ROOT, 'scripts/ci/test-database-cpu-hygiene-and-hot-fk-stall-messenger.py')],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
        timeout: 120_000,
      }
    );
    expect(res.status, `PG17 proof failed:\n${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('PG17_CPU_HYGIENE_PROOF_OK');
  }, 120_000);
});
