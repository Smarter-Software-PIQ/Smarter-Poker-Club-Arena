/**
 * PHASE 14 REINDEX CONCURRENTLY WORKFLOW AND 2XL / CCX33 CUTOVER RUNBOOK LAW
 *
 * Registry: docs/laws.d/tests-phase14-reindex-workflow-and-cutover-runbook.md
 *
 * Guards:
 *  1. .github/workflows/reindex-concurrently-bloat.yml is strictly owner-dispatched
 *     (workflow_dispatch ONLY, zero schedule/cron triggers), pins every action
 *     to a 40-char commit SHA with release comment, refuses bot dispatches, runs
 *     with contents: read in ci-main, and installs pg@8.
 *  2. scripts/ci/reindex-concurrently-bloat-lib.mjs enforces the hardcoded
 *     allowlist of live-measured B-tree indexes, rejects SQL injection and
 *     unallowlisted identifiers, enforces break/maintenance time windows
 *     (:48..:04 UTC and 03:30-04:15 America/Chicago across CST and CDT), and
 *     enforces fresh (<24h) >= 2x free-disk headroom.
 *  3. scripts/ci/reindex-concurrently-bloat.mjs uses REINDEX INDEX CONCURRENTLY,
 *     never executes table-locking rewrites or transactions around REINDEX, sets
 *     statement_timeout=0, lock_timeout='5s', maintenance_work_mem='512MB', and
 *     checks fn_platform_frozen() and fn_ca_backup_export_in_progress().
 *  4. docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md contains zero em/en dashes,
 *     cites only existing repository paths and workflows, and uses only
 *     fail-closed SSH aliases (ca-engine / ca-backup).
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { classifyUses } from '../scripts/ci/check-actions-pinned.mjs';
import { cronLines } from './no-workflow-gains-a-new-timer.law.test';
import {
  ALLOWLISTED_INDEXES,
  ALLOWLISTED_TABLES,
  DROP_ORPHAN_BACKOFF_MS,
  DROP_ORPHAN_MAX_ATTEMPTS,
  IDENT_RE,
  INVALID_ORPHAN_SUFFIX_RE,
  buildDropInvalidOrphanSql,
  buildReindexConcurrentlySql,
  evaluateDiskHeadroom,
  evaluateTimeWindow,
  formatBytesGiB,
  isInsideForbiddenWindow,
  isRecoverableReindexError,
  parseConfig,
  retryOnLockTimeout,
  sanitizeDatabaseUrl,
} from '../scripts/ci/reindex-concurrently-bloat-lib.mjs';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const WORKFLOW_PATH = '.github/workflows/reindex-concurrently-bloat.yml';
const LIB_PATH = 'scripts/ci/reindex-concurrently-bloat-lib.mjs';
const SCRIPT_PATH = 'scripts/ci/reindex-concurrently-bloat.mjs';
const RUNBOOK_PATH = 'docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md';

const EXPECTED_ALLOWLISTED_INDEXES = [
  'public.ca_hand_facts_observer_context_cover',
  'public.ca_hand_facts_club_user_roster_idx',
  'public.idx_ca_hand_facts_user_time',
  'public.ca_hand_facts_pkey',
  'public.ca_hand_facts_cash_member_time_cover',
  'public.ca_hand_facts_played_at_idx',
  'public.ca_hand_facts_cash_member_time_idx',
  'public.idx_ca_hand_facts_user_pos',
  'public.idx_ca_hand_facts_user_class',
  'public.idx_ca_hand_facts_runout_time_cover',
  'public.daily_challenge_progress_events_pkey',
  'public.idx_daily_challenge_progress_events_created_at',
  'public.horse_adaptive_journal_scope_window',
  'public.horse_adaptive_journal_metadata_cover',
  'public.horse_adaptive_journal_retention',
  'public.horse_adaptive_observation_journal_pkey',
  'public.ca_settlements_settlement_type_external_ref_key',
  'public.idx_ca_settlements_table_hand',
  'public.ca_settlements_pkey',
  'public.idx_ca_settlements_updated_at',
  'public.ca_hand_fact_projection_receipts_pkey',
  'public.ca_hand_fact_projection_receipts_projected_at_idx',
  'public.cash_cluster_events_by_game',
  'public.cash_cluster_events_pkey',
  'smarter_private.horse_adaptive_statistics_pkey',
  'smarter_private.horse_adaptive_statistics_scope',
  'smarter_private.horse_adaptive_statistics_age',
  'smarter_private.horse_adaptive_batch_hand_membership_pkey',
  'smarter_private.horse_adaptive_membership_batch_cover',
  'public.idx_hand_history_time_identity',
  'public.idx_hand_history_created',
  'public.idx_hand_history_table_created_id',
  'public.idx_hand_history_hand_number_lookup',
  'public.uq_hand_history_global_hand_number',
  'public.idx_hand_history_players_gin',
  'public.idx_hand_history_table_handnum',
  'public.idx_hand_history_tournament_created',
  'public.hand_history_pkey',
  'public.idx_hand_history_table_created',
  'public.idx_hand_history_horse_legacy_context',
  'public.idx_hand_history_cash_rake_unbanked',
  'public.hand_atomic_commits_hand_number_key',
  'public.hand_atomic_commits_pkey',
  'public.hand_atomic_commits_hand_id_key',
  'public.idx_hand_atomic_commit_identity',
  'public.idx_hand_atomic_commits_hand_id_committed_cover',
  'public.horse_accepted_window_time',
  'public.idx_hand_state_snapshots_created_at',
  'public.idx_hand_state_snapshots_table_hand',
  'public.hand_state_snapshots_pkey',
  'public.idx_hand_state_snapshots_retention_cover',
  'public.idx_hand_state_snapshots_table_complete',
];

describe('Phase 14 reindex-concurrently-bloat workflow contract', () => {
  const yamlText = read(WORKFLOW_PATH);
  const wf = parse(yamlText) as {
    name: string;
    on: Record<string, { inputs?: Record<string, Record<string, unknown>> }>;
    concurrency: { group: string; 'cancel-in-progress': boolean };
    permissions: Record<string, string>;
    jobs: Record<
      string,
      {
        if?: string;
        'runs-on'?: string;
        environment?: string;
        'timeout-minutes'?: number;
        steps?: Array<{ uses?: string; run?: string; env?: Record<string, string> }>;
      }
    >;
  };

  it('triggers on workflow_dispatch ONLY with zero schedule or cron triggers', () => {
    expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
    expect(cronLines(yamlText)).toEqual([]);
    expect(yamlText).not.toMatch(/^\s*schedule:/m);
  });

  it('declares exact bounded inputs with safe defaults', () => {
    const inputs = wf.on.workflow_dispatch.inputs ?? {};
    expect(inputs.mode).toMatchObject({
      type: 'choice',
      default: 'measure-only',
      options: ['measure-only', 'reindex-concurrently', 'cleanup-invalid-only'],
    });
    expect(inputs.indexes).toMatchObject({ type: 'string', default: '' });
    expect(inputs.max_minutes).toMatchObject({ type: 'string', default: '45' });
    expect(inputs.min_free_disk_factor).toMatchObject({ type: 'string', default: '2' });
  });

  it('enforces read-only token, non-cancelling concurrency, ci-main env, and bot-dispatch guard', () => {
    expect(wf.concurrency).toEqual({
      group: 'reindex-concurrently-bloat',
      'cancel-in-progress': false,
    });
    expect(wf.permissions).toEqual({ contents: 'read' });

    const job = wf.jobs.reindex;
    expect(job).toBeDefined();
    expect(job.if).toBe(
      "(github.actor != 'github-actions[bot]' && github.triggering_actor != 'github-actions[bot]') && !(github.run_attempt != '1' && github.triggering_actor == 'github-actions[bot]')"
    );
    expect(job['runs-on']).toBe('ubuntu-latest');
    expect(job.environment).toBe('ci-main');
    expect(job['timeout-minutes']).toBe(200);
  });

  it('pins every action to a 40-char commit SHA and invokes the reindex runner with pg@8', () => {
    const usesLines = yamlText
      .split('\n')
      .map((line) => /^\s*(?:-\s+)?uses:\s*(.*)$/.exec(line)?.[1])
      .filter((v): v is string => Boolean(v));
    expect(usesLines.length).toBe(2);
    for (const raw of usesLines) {
      expect(classifyUses(raw).ok, raw).toBe(true);
    }
    expect(yamlText).toContain(
      'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5.1.0'
    );
    expect(yamlText).toContain(
      'actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6.5.0'
    );
    expect(yamlText).toContain('npm i pg@8 --no-save --no-audit --no-fund');

    const runStep = (wf.jobs.reindex.steps ?? []).find((s) =>
      String(s.run ?? '').includes('scripts/ci/reindex-concurrently-bloat.mjs')
    );
    expect(runStep).toBeDefined();
    expect(runStep?.env).toEqual({
      DATABASE_URL: '${{ secrets.DATABASE_URL }}',
      MODE: '${{ inputs.mode }}',
      INDEXES: '${{ inputs.indexes }}',
      MAX_MINUTES: '${{ inputs.max_minutes }}',
      MIN_FREE_DISK_FACTOR: '${{ inputs.min_free_disk_factor }}',
    });
  });
});

describe('Phase 14 reindex-concurrently-bloat-lib safety gates and validation', () => {
  it('hardcodes all 52 allowlisted live-measured indexes across 11 tables with safe identifiers', () => {
    expect(ALLOWLISTED_INDEXES).toHaveLength(52);
    expect(ALLOWLISTED_INDEXES.map((e) => e.fqIndex)).toEqual(EXPECTED_ALLOWLISTED_INDEXES);
    expect(new Set(ALLOWLISTED_INDEXES.map((e) => e.fqIndex)).size).toBe(
      EXPECTED_ALLOWLISTED_INDEXES.length
    );
    expect(ALLOWLISTED_TABLES).toHaveLength(11);
    expect(ALLOWLISTED_TABLES).toEqual(
      expect.arrayContaining([
        'public.hand_history',
        'public.hand_atomic_commits',
        'public.hand_state_snapshots',
      ])
    );
    for (const entry of ALLOWLISTED_INDEXES) {
      expect(IDENT_RE.test(entry.schema)).toBe(true);
      expect(IDENT_RE.test(entry.table)).toBe(true);
      expect(IDENT_RE.test(entry.index)).toBe(true);
    }
  });

  it('rejects invalid modes, bounds, unallowlisted index names, and SQL injection payloads', () => {
    expect(parseConfig({ MODE: 'vacuum-full' }).ok).toBe(false);
    expect(parseConfig({ MODE: 'drop-all' }).ok).toBe(false);

    for (const badMin of ['0', '-1', '181', '45.5', 'abc', '45; DROP TABLE x']) {
      expect(parseConfig({ MODE: 'measure-only', MAX_MINUTES: badMin }).ok, badMin).toBe(false);
    }
    for (const badFactor of ['1', '1.99', '5.1', '0', '-2', 'NaN', '2; --']) {
      expect(
        parseConfig({ MODE: 'measure-only', MIN_FREE_DISK_FACTOR: badFactor }).ok,
        badFactor
      ).toBe(false);
    }

    // Empty indexes is refused for reindex-concurrently, allowed for measure-only & cleanup-invalid-only
    expect(parseConfig({ MODE: 'reindex-concurrently', INDEXES: '' }).ok).toBe(false);
    expect(parseConfig({ MODE: 'measure-only', INDEXES: '' }).ok).toBe(true);
    expect(parseConfig({ MODE: 'cleanup-invalid-only', INDEXES: '' }).ok).toBe(true);

    // Unallowlisted and SQL injection index strings are always refused
    const hostileIndexes = [
      'public.users_pkey',
      'pg_catalog.pg_class_oid_index',
      'ca_hand_facts_pkey',
      'public.ca_hand_facts_pkey; DROP TABLE public.ca_settlements; --',
      '"public"."ca_hand_facts_pkey"',
      'public.ca_hand_facts_pkey UNION SELECT 1',
      'public.ca_hand_facts_pkey\nDROP INDEX public.ca_settlements_pkey',
      'public.ca_hand_facts_pkey,',
      ',public.ca_hand_facts_pkey',
      'public.ca_hand_facts_pkey, public.not_in_allowlist',
    ];
    for (const raw of hostileIndexes) {
      expect(parseConfig({ MODE: 'reindex-concurrently', INDEXES: raw }).ok, raw).toBe(false);
      expect(parseConfig({ MODE: 'measure-only', INDEXES: raw }).ok, raw).toBe(false);
    }
  });

  it('accepts valid allowlisted CSV and batch-safe configs and deduplicates repeated entries', () => {
    const batch = parseConfig({
      MODE: 'reindex-concurrently',
      INDEXES: 'batch-safe',
      MAX_MINUTES: '60',
      MIN_FREE_DISK_FACTOR: '2.5',
    });
    expect(batch.ok).toBe(true);
    if (batch.ok) {
      expect(batch.config.batchSafe).toBe(true);
      expect(batch.config.maxMinutes).toBe(60);
      expect(batch.config.minFreeDiskFactor).toBe(2.5);
      expect(batch.config.targets).toHaveLength(EXPECTED_ALLOWLISTED_INDEXES.length);
    }

    const explicit = parseConfig({
      MODE: 'reindex-concurrently',
      INDEXES:
        'public.ca_settlements_pkey, smarter_private.horse_adaptive_statistics_age, public.ca_settlements_pkey',
    });
    expect(explicit.ok).toBe(true);
    if (explicit.ok) {
      expect(explicit.config.batchSafe).toBe(false);
      expect(explicit.config.targets.map((t) => t.fqIndex)).toEqual([
        'public.ca_settlements_pkey',
        'smarter_private.horse_adaptive_statistics_age',
      ]);
    }
  });

  it('builds strictly allowlisted REINDEX INDEX CONCURRENTLY and orphan DROP INDEX CONCURRENTLY SQL', () => {
    const entry = ALLOWLISTED_INDEXES[0];
    expect(buildReindexConcurrentlySql(entry)).toBe(
      `REINDEX INDEX CONCURRENTLY "${entry.schema}"."${entry.index}"`
    );
    expect(() =>
      buildReindexConcurrentlySql({ schema: 'public', table: 'users', index: 'users_pkey' })
    ).toThrow();
    expect(() =>
      buildReindexConcurrentlySql({
        schema: 'public',
        table: 'ca_hand_facts',
        index: 'ca_hand_facts_pkey; DROP TABLE x',
      })
    ).toThrow();

    expect(
      buildDropInvalidOrphanSql({
        schema: 'public',
        table: 'ca_hand_facts',
        indexName: 'ca_hand_facts_pkey_ccnew',
      })
    ).toBe('DROP INDEX CONCURRENTLY IF EXISTS "public"."ca_hand_facts_pkey_ccnew"');

    expect(
      buildDropInvalidOrphanSql({
        schema: 'smarter_private',
        table: 'horse_adaptive_statistics',
        indexName: 'horse_adaptive_statistics_age_ccold1',
      })
    ).toBe(
      'DROP INDEX CONCURRENTLY IF EXISTS "smarter_private"."horse_adaptive_statistics_age_ccold1"'
    );

    expect(
      buildReindexConcurrentlySql({
        schema: 'public',
        table: 'hand_history',
        index: 'idx_hand_history_players_gin',
      })
    ).toBe('REINDEX INDEX CONCURRENTLY "public"."idx_hand_history_players_gin"');

    expect(
      buildDropInvalidOrphanSql({
        schema: 'public',
        table: 'hand_atomic_commits',
        indexName: 'hand_atomic_commits_pkey_ccnew',
      })
    ).toBe('DROP INDEX CONCURRENTLY IF EXISTS "public"."hand_atomic_commits_pkey_ccnew"');

    expect(
      buildDropInvalidOrphanSql({
        schema: 'public',
        table: 'hand_state_snapshots',
        indexName: 'hand_state_snapshots_pkey_ccnew',
      })
    ).toBe('DROP INDEX CONCURRENTLY IF EXISTS "public"."hand_state_snapshots_pkey_ccnew"');

    // Must refuse dropping live index without _ccnew/_ccold suffix or on non-allowlisted table
    expect(() =>
      buildDropInvalidOrphanSql({
        schema: 'public',
        table: 'ca_hand_facts',
        indexName: 'ca_hand_facts_pkey',
      })
    ).toThrow();
    expect(() =>
      buildDropInvalidOrphanSql({
        schema: 'public',
        table: 'users',
        indexName: 'users_pkey_ccnew',
      })
    ).toThrow();
  });

  it('blocks UTC :48..:04 break transitions and America/Chicago 03:30-04:15 in both CST and CDT', () => {
    // UTC :48..:04 break guard (noon UTC = 06:00 CST, outside Chicago maintenance)
    for (const utcIso of [
      '2026-12-12T12:48:00Z',
      '2026-12-12T12:55:00Z',
      '2026-12-12T12:59:59Z',
      '2026-12-12T13:00:00Z',
      '2026-12-12T13:04:59Z',
    ]) {
      expect(isInsideForbiddenWindow(new Date(utcIso)), utcIso).toBe(true);
    }

    // Safe times outside both guards
    for (const safeIso of [
      '2026-12-12T12:05:00Z',
      '2026-12-12T12:30:00Z',
      '2026-12-12T12:47:59Z',
      '2026-12-12T09:29:00Z', // 03:29 CST
      '2026-12-12T10:16:00Z', // 04:16 CST
      '2026-07-12T08:29:00Z', // 03:29 CDT
      '2026-07-12T09:16:00Z', // 04:16 CDT
    ]) {
      expect(isInsideForbiddenWindow(new Date(safeIso)), safeIso).toBe(false);
    }

    // Daily America/Chicago 03:30-04:15 in winter CST (UTC-6 -> 09:30-10:15 UTC)
    for (const cstIso of [
      '2026-12-12T09:30:00Z',
      '2026-12-12T09:45:00Z',
      '2026-12-12T10:10:00Z',
      '2026-12-12T10:15:00Z',
    ]) {
      const ev = evaluateTimeWindow(new Date(cstIso));
      expect(ev.forbidden, cstIso).toBe(true);
      expect(ev.inChicagoMaintenanceWindow, cstIso).toBe(true);
      expect(ev.reasons.some((r) => r.includes('03:30-04:15'))).toBe(true);
    }

    // Daily America/Chicago 03:30-04:15 in summer CDT (UTC-5 -> 08:30-09:15 UTC)
    for (const cdtIso of [
      '2026-07-12T08:30:00Z',
      '2026-07-12T08:45:00Z',
      '2026-07-12T09:10:00Z',
      '2026-07-12T09:15:00Z',
    ]) {
      const ev = evaluateTimeWindow(new Date(cdtIso));
      expect(ev.forbidden, cdtIso).toBe(true);
      expect(ev.inChicagoMaintenanceWindow, cdtIso).toBe(true);
      expect(ev.reasons.some((r) => r.includes('03:30-04:15'))).toBe(true);
    }

    // UTC break guard outside Chicago maintenance exposes exact flags separately
    const breakOnly = evaluateTimeWindow(new Date('2026-12-12T12:55:00Z'));
    expect(breakOnly.inUtcBreakGuard).toBe(true);
    expect(breakOnly.inChicagoMaintenanceWindow).toBe(false);
  });

  it('enforces fresh (<24h) free disk headroom >= min_free_disk_factor * index_bytes', () => {
    const now = new Date('2026-12-12T20:00:00Z');
    const freshSample = new Date('2026-12-12T19:55:00Z');
    const staleSample = new Date('2026-12-11T19:50:00Z');
    const gib = 1024 ** 3;

    // 100 GiB free vs 40 GiB index at factor 2 -> 80 GiB required -> PASS
    expect(
      evaluateDiskHeadroom({
        fsAvailBytes: 100 * gib,
        sampledAt: freshSample,
        indexBytes: 40 * gib,
        minFreeDiskFactor: 2,
        now,
      }).ok
    ).toBe(true);

    // 100 GiB free vs 40 GiB index at factor 3 -> 120 GiB required -> FAIL
    expect(
      evaluateDiskHeadroom({
        fsAvailBytes: 100 * gib,
        sampledAt: freshSample,
        indexBytes: 40 * gib,
        minFreeDiskFactor: 3,
        now,
      }).ok
    ).toBe(false);

    // Stale (>24h) metric -> FAIL even with abundant space
    expect(
      evaluateDiskHeadroom({
        fsAvailBytes: 400 * gib,
        sampledAt: staleSample,
        indexBytes: 1 * gib,
        minFreeDiskFactor: 2,
        now,
      }).ok
    ).toBe(false);

    // Missing / null metric -> FAIL
    expect(
      evaluateDiskHeadroom({
        fsAvailBytes: null,
        sampledAt: freshSample,
        indexBytes: 1 * gib,
        minFreeDiskFactor: 2,
        now,
      }).ok
    ).toBe(false);
    expect(formatBytesGiB(null)).toBe('n/a');
    expect(formatBytesGiB(2 * gib)).toBe('2.00 GiB');
  });

  it('sanitizes DATABASE_URL by stripping ssl query overrides and refusing bad schemes', () => {
    const ok = sanitizeDatabaseUrl(
      'postgresql://user:pass@db.example.invalid:5432/postgres?sslmode=disable&ssl=false&sslrootcert=/tmp/x&connect_timeout=10'
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.connectionString).not.toContain('sslmode');
      expect(ok.connectionString).not.toContain('ssl=');
      expect(ok.connectionString).not.toContain('sslrootcert');
      expect(ok.connectionString).toContain('connect_timeout=10');
    }
    expect(sanitizeDatabaseUrl('http://example.invalid').ok).toBe(false);
    expect(sanitizeDatabaseUrl('').ok).toBe(false);
  });

  it('classifies only transient lock timeout (55P03) and statement cancellation (57014) as recoverable', () => {
    expect(isRecoverableReindexError({ code: '55P03' })).toBe(true);
    expect(
      isRecoverableReindexError(
        Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' })
      )
    ).toBe(true);
    expect(isRecoverableReindexError({ code: '57014' })).toBe(true);
    expect(
      isRecoverableReindexError(
        Object.assign(new Error('canceling statement due to user request'), { code: '57014' })
      )
    ).toBe(true);

    for (const nonRecoverable of [
      { code: '42P01' },
      { code: '53100' },
      { code: '57P01' },
      { code: '40P01' },
      { code: '' },
      {},
      undefined,
      null,
      '55P03',
      '57014',
    ]) {
      expect(isRecoverableReindexError(nonRecoverable)).toBe(false);
    }
  });

  it('matches both _ccnew and _ccold orphan suffixes and retries dropInvalidOrphan up to 3 attempts with 2s/4s backoff on 55P03 only', async () => {
    expect(DROP_ORPHAN_MAX_ATTEMPTS).toBe(3);
    expect(DROP_ORPHAN_BACKOFF_MS).toEqual([2000, 4000]);
    for (const orphanName of [
      'hand_history_pkey_ccnew',
      'hand_history_pkey_ccnew1',
      'hand_history_pkey_ccold',
      'hand_history_pkey_ccold2',
    ]) {
      expect(INVALID_ORPHAN_SUFFIX_RE.test(orphanName), orphanName).toBe(true);
    }
    expect(INVALID_ORPHAN_SUFFIX_RE.test('hand_history_pkey')).toBe(false);

    // Retries 55P03 twice with [2000, 4000] backoff and succeeds on attempt 3
    const sleeps: number[] = [];
    let attempts = 0;
    const result = await retryOnLockTimeout(
      async () => {
        attempts += 1;
        if (attempts < 3) {
          throw Object.assign(new Error('lock timeout'), { code: '55P03' });
        }
        return 'dropped';
      },
      { sleepFn: async (ms: number) => void sleeps.push(ms) }
    );
    expect(result).toBe('dropped');
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([2000, 4000]);

    // Exhausts 3 attempts on persistent 55P03 and throws
    const exhaustedSleeps: number[] = [];
    let exhaustedAttempts = 0;
    await expect(
      retryOnLockTimeout(
        async () => {
          exhaustedAttempts += 1;
          throw Object.assign(new Error('persistent lock timeout'), { code: '55P03' });
        },
        { sleepFn: async (ms: number) => void exhaustedSleeps.push(ms) }
      )
    ).rejects.toMatchObject({ code: '55P03' });
    expect(exhaustedAttempts).toBe(3);
    expect(exhaustedSleeps).toEqual([2000, 4000]);

    // Non-55P03 errors fail immediately on attempt 1 with zero retries
    const nonLockSleeps: number[] = [];
    let nonLockAttempts = 0;
    await expect(
      retryOnLockTimeout(
        async () => {
          nonLockAttempts += 1;
          throw Object.assign(new Error('disk full'), { code: '53100' });
        },
        { sleepFn: async (ms: number) => void nonLockSleeps.push(ms) }
      )
    ).rejects.toMatchObject({ code: '53100' });
    expect(nonLockAttempts).toBe(1);
    expect(nonLockSleeps).toEqual([]);
  });
});

describe('Phase 14 reindex-concurrently-bloat runner script contract', () => {
  const scriptSrc = read(SCRIPT_PATH);
  const libSrc = read(LIB_PATH);
  const combined = `${libSrc}\n${scriptSrc}`;

  it('uses REINDEX INDEX CONCURRENTLY, never table-locking rewrites or transaction blocks', () => {
    expect(libSrc).toContain('REINDEX INDEX CONCURRENTLY');
    expect(scriptSrc).toContain('buildReindexConcurrentlySql');
    expect(combined).not.toMatch(/VACUUM\s+FULL/i);
    expect(combined).not.toMatch(/\bREINDEX\s+(?:TABLE|DATABASE|SCHEMA|SYSTEM)\b/i);
    expect(combined).not.toMatch(/\bREINDEX\s+INDEX\s+(?!CONCURRENTLY\b)/i);
    expect(scriptSrc).not.toMatch(/client\.query\([^)]*\b(?:BEGIN|COMMIT)\b/i);
  });

  it('sets required session timeouts, work mem, pinned TLS CA, and safety gate SQL', () => {
    expect(scriptSrc).toContain('scripts/ci/certificates/supabase-prod-ca-2021.crt');
    expect(scriptSrc).toContain('rejectUnauthorized: true');
    expect(scriptSrc).toContain("application_name: 'reindex-concurrently-bloat'");
    expect(scriptSrc).toContain('SET statement_timeout = 0');
    expect(scriptSrc).toContain("SET lock_timeout = '5s'");
    expect(scriptSrc).toContain("SET maintenance_work_mem = '512MB'");
    expect(scriptSrc).toContain('public.fn_platform_frozen()');
    expect(scriptSrc).toContain('smarter_private.fn_ca_backup_export_in_progress()');
    expect(scriptSrc).toContain("state = 'idle in transaction'");
    expect(scriptSrc).toContain("interval '30 seconds'");
    expect(scriptSrc).toContain('smarter_private.infra_metric_samples');
    expect(scriptSrc).toContain('fs_data_avail_b');
    expect(scriptSrc).toContain(
      "pg_catalog.pg_input_is_valid(sample ->> 'fs_data_avail_b', 'numeric')"
    );
    expect(scriptSrc).toContain(
      "trunc((sample ->> 'fs_data_avail_b')::numeric)::bigint AS fs_avail_bytes"
    );
    expect(scriptSrc).not.toContain(
      "pg_catalog.pg_input_is_valid(sample ->> 'fs_data_avail_b', 'bigint')"
    );
    expect(scriptSrc).toContain('smarter_private.infra_metric_days');
    expect(scriptSrc).toContain('fs_avail_gb_min');
    expect(scriptSrc).toContain('NOT i.indisvalid');
    expect(libSrc).toContain('DROP INDEX CONCURRENTLY IF EXISTS');
    expect(scriptSrc).toContain('pg_relation_size');
    expect(scriptSrc).toContain('GITHUB_STEP_SUMMARY');
  });

  it('recovers per-index on 55P03/57014 in multi-index batches only after verified orphan cleanup', () => {
    const reindexExecPos = scriptSrc.indexOf('await client.query(sql);');
    expect(reindexExecPos).toBeGreaterThan(-1);
    const catchStart = scriptSrc.indexOf('} catch (err) {', reindexExecPos);
    const finallyStart = scriptSrc.indexOf('} finally {', catchStart);
    expect(catchStart).toBeGreaterThan(reindexExecPos);
    expect(finallyStart).toBeGreaterThan(catchStart);

    const catchBlock = scriptSrc.slice(catchStart, finallyStart);
    const cleanupQueryPos = catchBlock.indexOf('queryInvalidOrphans([target.fqTable])');
    const dropOrphanPos = catchBlock.indexOf('dropInvalidOrphan(orphan)');
    const verifyCleanPos = catchBlock.indexOf('remainingOrphansCount === 0');
    const recoverablePos = catchBlock.indexOf('isRecoverableReindexError(err)');
    const multiBatchGuardPos = catchBlock.indexOf('orderedTargets.length > 1');
    const skipLogPos = catchBlock.indexOf('[reindex] SKIP_AFTER_CLEANUP');
    const failExitPos = catchBlock.indexOf('finish(\n        3,');

    expect(cleanupQueryPos).toBeGreaterThan(-1);
    expect(dropOrphanPos).toBeGreaterThan(cleanupQueryPos);
    expect(verifyCleanPos).toBeGreaterThan(dropOrphanPos);
    expect(recoverablePos).toBeGreaterThan(verifyCleanPos);
    expect(multiBatchGuardPos).toBeGreaterThan(verifyCleanPos);
    expect(skipLogPos).toBeGreaterThan(recoverablePos);
    expect(failExitPos).toBeGreaterThan(skipLogPos);
    expect(catchBlock).toContain('INVALID_ORPHAN_SUFFIX_RE.test(o.indexName)');
    expect(catchBlock).not.toContain('/_ccnew[0-9]*$/');
    expect(catchBlock).toContain('_ccnew/_ccold');
    expect(catchBlock).toContain('cleanupSucceeded &&');
    expect(catchBlock).toContain('remainingOrphansCount === 0 &&');
    expect(catchBlock).toContain('orderedTargets.length > 1 &&');
    expect(catchBlock).toContain('isRecoverableReindexError(err)');
    // Also verify all-skipped batches still fail loudly with exit 1
    expect(scriptSrc).toContain('if (completed.length === 0 && skipped.length > 0)');
  });

  it('hardens dropInvalidOrphan retry, cleanup-invalid-only gates, Gate 5 indisvalid check, and early-break accounting', () => {
    // 1. Bounded retry on 55P03 inside dropInvalidOrphan
    expect(scriptSrc).toContain('retryOnLockTimeout(() => client.query(sql)');
    expect(scriptSrc).toContain('maxAttempts: DROP_ORPHAN_MAX_ATTEMPTS');
    expect(scriptSrc).toContain('backoffMs: DROP_ORPHAN_BACKOFF_MS');

    // 2. cleanup-invalid-only enforces Chicago 03:30-04:15 maintenance window and idle-in-txn > 30s
    const cleanupStart = scriptSrc.indexOf("if (config.mode === 'cleanup-invalid-only')");
    const reindexStart = scriptSrc.indexOf("// mode === 'reindex-concurrently'");
    expect(cleanupStart).toBeGreaterThan(-1);
    expect(reindexStart).toBeGreaterThan(cleanupStart);
    const cleanupBlock = scriptSrc.slice(cleanupStart, reindexStart);
    expect(cleanupBlock).toContain('if (timeGate.inChicagoMaintenanceWindow)');
    expect(cleanupBlock).toContain('if (idleTxn.count > 0)');
    expect(cleanupBlock).toContain('[reindex] REFUSED (cleanup-invalid-only):');

    // 3. Gate 5 verifies indisvalid = true live before REINDEX INDEX CONCURRENTLY
    expect(scriptSrc).toContain('async function queryTargetIndexState(fqIndex)');
    expect(scriptSrc).toContain('const targetState = await queryTargetIndexState(target.fqIndex);');
    expect(scriptSrc).toContain('if (!targetState.indisvalid)');

    // 4. All 5 early loop breaks record every remaining unprocessed target in skipped
    expect(scriptSrc).toContain('const deferRemaining = (startIndex, reason) => {');
    const deferCalls = scriptSrc.match(/deferRemaining\(i,\s*(?:stopReason|reason)\);/g) ?? [];
    expect(deferCalls).toHaveLength(5);
  });
});

describe('Phase 14 2XL and CCX33 cutover runbook contract', () => {
  const runbook = read(RUNBOOK_PATH);
  const PATH_REF = /`((?:\.github|server|scripts|docs|tests|supabase|src)\/[^`\s]+)`/g;
  const WORKFLOW_REF = /`([A-Za-z0-9._-]+\.yml)`/g;

  it('carries zero em dashes or en dashes', () => {
    expect(runbook).not.toMatch(/[\u2013\u2014]/);
  });

  it('cites only existing repository paths and workflows', () => {
    const citedPaths: string[] = [];
    for (const m of runbook.matchAll(PATH_REF)) {
      const raw = m[1];
      if (/[*?<>]/.test(raw)) continue;
      citedPaths.push(raw.replace(/:\d+(-\d+)?$/, '').replace(/[),.;]+$/, ''));
    }
    expect(citedPaths.length).toBeGreaterThan(5);
    for (const rel of citedPaths) {
      const abs = join(ROOT, rel);
      expect(existsSync(abs), `${RUNBOOK_PATH} cites missing path: ${rel}`).toBe(true);
      if (rel.endsWith('/')) {
        expect(statSync(abs).isDirectory(), `${rel} must be a directory`).toBe(true);
      }
    }

    const workflows = new Set(readdirSync(join(ROOT, '.github/workflows')));
    for (const m of runbook.matchAll(WORKFLOW_REF)) {
      expect(workflows.has(m[1]), `${RUNBOOK_PATH} cites missing workflow: ${m[1]}`).toBe(true);
    }
  });

  it('documents the mandatory cutover windows, ordering rule, and fail-closed SSH hygiene', () => {
    for (const required of [
      '04:00-04:05 America/Chicago',
      'ccx43',
      'ccx33',
      '$329.49/mo',
      '$165.99/mo',
      '-$163.50/mo',
      '184 GB < 240 GB',
      'hvh-preserve-*',
      '/Volumes/SmarterArchives',
      'ci_4xlarge',
      'ci_2xlarge',
      '$964/mo',
      '$410/mo',
      '-$554.00/mo',
      'db_pool=40',
      '6,000',
      '3,000',
      'scripts/ops/db-2xl-headroom-delta.mjs',
      '.github/workflows/reindex-concurrently-bloat.yml',
      '2,454 GB',
      '17.12',
      'ssh ca-engine',
      'Completed live `2026-12-13`',
      '180334729',
      '360 GB',
    ]) {
      expect(runbook, `missing required runbook detail: ${required}`).toContain(required);
    }
    expect(runbook).not.toContain('320 GB');
    expect(runbook).not.toMatch(/ssh\s+[^\n]*(?:5\.161\.(?:252\.33|236\.0)|49\.13\.232\.218)/);
  });
});
