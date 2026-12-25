import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// @ts-expect-error plain ESM module
import {
  TABLE_SIZE_AND_LOCK_GUARD_FROM,
  MAX_ORDINARY_CONCURRENT_INDEX_PAGES,
  HOT_ACCESS_EXCLUSIVE_TABLES,
  TABLE_SIZE_AND_LOCK_GUARD_NAME,
  LARGE_TABLE_INDEX_OK_MIN_LEN,
  largeTableIndexExemption,
  buildTableStatsMap,
  stripCommentsAndDollarQuotes,
  tableSizeAndLockFindings,
} from '../../scripts/ci/migration-table-size-and-lock-guard.mjs';
// @ts-expect-error plain ESM module
import { verdict } from '../../scripts/ci/migration-guards-before-merge.mjs';
// @ts-expect-error plain ESM module
import { parseTableStats } from '../../scripts/ci/window-queue-rehearsal.mjs';

const ROOT = resolve(__dirname, '../..');
const MIG_DIR = join(ROOT, 'supabase/migrations');
const NEW_FILE = '20261216220000_example_guard_test.sql';

const PROD_LIKE_STATS = buildTableStatsMap(
  parseTableStats([
    {
      schemaname: 'public',
      relname: 'cash_cluster_events',
      est_rows: 110_000_000,
      rel_bytes: 5_439_498 * 8192,
      rel_pages: 5_439_498,
    },
    {
      schemaname: 'public',
      relname: 'horse_adaptive_observation_journal',
      est_rows: 95_000_000,
      rel_bytes: 5_640_000 * 8192,
      rel_pages: 5_640_000,
    },
    {
      schemaname: 'public',
      relname: 'hand_history',
      est_rows: 42_000_000,
      rel_bytes: 2_060_000 * 8192,
      rel_pages: 2_060_000,
    },
    {
      schemaname: 'public',
      relname: 'tables',
      est_rows: 5_000,
      rel_bytes: 2_500 * 8192,
      rel_pages: 2_500,
    },
    {
      schemaname: 'public',
      relname: 'tournaments',
      est_rows: 25_000,
      rel_bytes: 12_000 * 8192,
      rel_pages: 12_000,
    },
    {
      schemaname: 'public',
      relname: 'boundary_exact',
      est_rows: 10_000_000,
      rel_bytes: MAX_ORDINARY_CONCURRENT_INDEX_PAGES * 8192,
      rel_pages: MAX_ORDINARY_CONCURRENT_INDEX_PAGES,
    },
    {
      schemaname: 'public',
      relname: 'boundary_over',
      est_rows: 10_000_001,
      rel_bytes: (MAX_ORDINARY_CONCURRENT_INDEX_PAGES + 1) * 8192,
      rel_pages: MAX_ORDINARY_CONCURRENT_INDEX_PAGES + 1,
    },
  ])
);

describe('pre-merge table-size (rel_pages) and hot-table lock guard', () => {
  it('exports the pinned cutoff, page ceiling, and hot exclusive table set', () => {
    expect(TABLE_SIZE_AND_LOCK_GUARD_FROM).toBe('20261216220000');
    expect(MAX_ORDINARY_CONCURRENT_INDEX_PAGES).toBe(1_500_000);
    expect(LARGE_TABLE_INDEX_OK_MIN_LEN).toBe(16);
    expect([...HOT_ACCESS_EXCLUSIVE_TABLES].sort()).toEqual([
      'public.cash_cluster_events',
      'public.club_members',
      'public.hand_atomic_commits',
      'public.hand_history',
      'public.table_seats',
      'public.tables',
      'public.tournament_players',
      'public.tournaments',
    ]);
  });

  it('stripCommentsAndDollarQuotes removes line comments, nested block comments, and dollar-quoted bodies while preserving literals', () => {
    const sql = [
      '-- ALTER TABLE public.tournaments ADD COLUMN nope text;',
      '/* DROP TABLE public.tables; /* nested /* deeper */ DROP INDEX public.idx_x; */ still comment */',
      "SELECT '-- kept /* kept */ $$kept$$', E'it\\'s -- still kept', \"col--quoted\", $1;",
      'CREATE OR REPLACE FUNCTION public.fn_demo() RETURNS void LANGUAGE plpgsql AS $fn$',
      'BEGIN',
      '  ALTER TABLE public.tournaments ADD COLUMN inside_fn text;',
      '  DROP INDEX public.idx_inside_fn;',
      '  TRUNCATE public.hand_history;',
      'END $fn$;',
      'CREATE OR REPLACE FUNCTION public.fn_bare() RETURNS void LANGUAGE sql AS $$',
      '  DROP TABLE public.table_seats;',
      '$$;',
      'ALTER TABLE public.tournaments SET (autovacuum_vacuum_scale_factor = 0.02);',
    ].join('\n');

    const stripped = stripCommentsAndDollarQuotes(sql);
    expect(stripped).not.toContain('ADD COLUMN nope');
    expect(stripped).not.toContain('DROP TABLE public.tables');
    expect(stripped).not.toContain('DROP INDEX public.idx_x');
    expect(stripped).not.toContain('inside_fn');
    expect(stripped).not.toContain('idx_inside_fn');
    expect(stripped).not.toContain('TRUNCATE public.hand_history');
    expect(stripped).not.toContain('DROP TABLE public.table_seats');
    expect(stripped).toContain("'-- kept /* kept */ $$kept$$'");
    expect(stripped).toContain("E'it\\'s -- still kept'");
    expect(stripped).toContain('"col--quoted"');
    expect(stripped).toContain('$1');
    expect(stripped).toContain(
      'ALTER TABLE public.tournaments SET (autovacuum_vacuum_scale_factor = 0.02)'
    );
  });

  it('skips migrations older than TABLE_SIZE_AND_LOCK_GUARD_FROM and skips daily-maintenance migrations', () => {
    const dangerousSql = [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_big ON public.cash_cluster_events (game_id);',
      'BEGIN;',
      'ALTER TABLE public.tournaments ADD COLUMN x text;',
      'DROP INDEX IF EXISTS public.idx_old;',
      'CREATE TRIGGER trg_t AFTER INSERT ON public.tables FOR EACH ROW EXECUTE FUNCTION public.f();',
      'COMMIT;',
    ].join('\n');

    // Historical versions (< 20261216220000) never fail retroactively.
    expect(
      tableSizeAndLockFindings('20261216163000_old.sql', dangerousSql, PROD_LIKE_STATS)
    ).toEqual([]);
    expect(
      tableSizeAndLockFindings('20261216215959_just_before.sql', dangerousSql, PROD_LIKE_STATS)
    ).toEqual([]);

    // Exact cutoff (>= 20261216220000) IS enforced.
    expect(
      tableSizeAndLockFindings('20261216220000_at_cutoff.sql', dangerousSql, PROD_LIKE_STATS).length
    ).toBeGreaterThanOrEqual(4);

    // Daily-maintenance migrations are authorized for exclusive locks during 04:00 CST freeze.
    const windowSql = [
      '-- @install-window: daily-maintenance',
      '-- @locks: public.tournaments, public.tables',
      'BEGIN;',
      'ALTER TABLE public.tournaments ADD COLUMN x text;',
      'DROP INDEX IF EXISTS public.idx_old;',
      'CREATE TRIGGER trg_t AFTER INSERT ON public.tables FOR EACH ROW EXECUTE FUNCTION public.f();',
      'COMMIT;',
    ].join('\n');
    expect(tableSizeAndLockFindings(NEW_FILE, windowSql, PROD_LIKE_STATS)).toEqual([]);

    // A malformed @install-window declaration MUST NOT skip enforcement.
    const badWindowSql = windowSql.replace('daily-maintenance', 'hourly-window');
    expect(
      tableSizeAndLockFindings(NEW_FILE, badWindowSql, PROD_LIKE_STATS).length
    ).toBeGreaterThanOrEqual(3);
  });

  it('Check 1: refuses CREATE [UNIQUE] INDEX CONCURRENTLY on tables exceeding MAX_ORDINARY_CONCURRENT_INDEX_PAGES', () => {
    const sql = [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cce_feeder',
      "  ON public.cash_cluster_events (game_id, at DESC) WHERE kind = 'feeder_abandoned';",
      'CREATE UNIQUE INDEX CONCURRENTLY idx_haoj_id',
      '  ON ONLY public.horse_adaptive_observation_journal (id);',
      'CREATE INDEX CONCURRENTLY ON public.hand_history (created_at);',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_ok ON public.tables (club_id);',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_boundary_ok ON public.boundary_exact (id);',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_boundary_fail ON public.boundary_over (id);',
      'BEGIN;',
      'SELECT 1;',
      'COMMIT;',
    ].join('\n');

    const findings = tableSizeAndLockFindings(NEW_FILE, sql, PROD_LIKE_STATS);
    expect(findings.map((f: any) => f.table)).toEqual([
      'public.cash_cluster_events',
      'public.horse_adaptive_observation_journal',
      'public.hand_history',
      'public.boundary_over',
    ]);
    for (const f of findings) {
      expect(f.guard).toBe(TABLE_SIZE_AND_LOCK_GUARD_NAME);
      expect(f.kind).toBe('large-table-concurrent-index');
      expect(f.maxPages).toBe(MAX_ORDINARY_CONCURRENT_INDEX_PAGES);
      expect(f.reason).toContain(f.table);
      expect(f.reason).toContain(String(f.relPages));
      expect(f.reason).toContain(String(MAX_ORDINARY_CONCURRENT_INDEX_PAGES));
      expect(f.reason).toContain('@large-table-index-ok');
    }
  });

  it('Check 1: accepts Map (objects or numbers), parseTableStats array, plain object, or null tableStatsMap', () => {
    const sql = [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_big ON public.cash_cluster_events (game_id);',
      'BEGIN;',
      'SELECT 1;',
      'COMMIT;',
    ].join('\n');

    expect(
      tableSizeAndLockFindings(NEW_FILE, sql, new Map([['public.cash_cluster_events', 5_439_498]]))
    ).toHaveLength(1);
    expect(
      tableSizeAndLockFindings(
        NEW_FILE,
        sql,
        new Map([['cash_cluster_events', { rel_pages: 5_439_498 }]])
      )
    ).toHaveLength(1);
    expect(
      tableSizeAndLockFindings(NEW_FILE, sql, [
        { schemaname: 'public', relname: 'cash_cluster_events', rel_pages: 5_439_498 },
      ])
    ).toHaveLength(1);
    expect(
      tableSizeAndLockFindings(NEW_FILE, sql, {
        'public.cash_cluster_events': { rel_bytes: 5_439_498 * 8192 },
      })
    ).toHaveLength(1);
    // Absent stats does not crash or false-positive.
    expect(tableSizeAndLockFindings(NEW_FILE, sql, null)).toEqual([]);
    expect(tableSizeAndLockFindings(NEW_FILE, sql, new Map())).toEqual([]);
  });

  it('Check 1: honours -- @large-table-index-ok with >= 16 chars (refuses shorter reasons) and never lets it bypass Check 2', () => {
    const baseSql = [
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_big ON public.cash_cluster_events (game_id);',
      'BEGIN;',
      'SELECT 1;',
      'COMMIT;',
    ].join('\n');

    // Too short (< 16 chars) -> refused
    const tooShort = `-- @large-table-index-ok: short note\n${baseSql}`;
    expect(largeTableIndexExemption(tooShort)).toBeNull();
    expect(tableSizeAndLockFindings(NEW_FILE, tooShort, PROD_LIKE_STATS)).toHaveLength(1);

    // Valid (>= 16 chars) -> exempts Check 1
    const valid = `-- @large-table-index-ok: partial index matches <0.1% rows, measured 14s on Backup\n${baseSql}`;
    expect(largeTableIndexExemption(valid)).toContain('measured 14s on Backup');
    expect(tableSizeAndLockFindings(NEW_FILE, valid, PROD_LIKE_STATS)).toEqual([]);

    // Must NOT exempt Check 2 (hot-table exclusive DDL)
    const validPlusHotAlter = valid.replace(
      'SELECT 1;',
      'ALTER TABLE public.tournaments ADD COLUMN sneak text;'
    );
    const findings = tableSizeAndLockFindings(NEW_FILE, validPlusHotAlter, PROD_LIKE_STATS);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      kind: 'hot-table-exclusive-ddl',
      table: 'public.tournaments',
    });
  });

  it('Check 2: allows strictly SHARE UPDATE EXCLUSIVE ALTER TABLE actions on hot tables and refuses all ACCESS EXCLUSIVE actions', () => {
    const allowedSql = [
      'BEGIN;',
      'ALTER TABLE public.tournaments SET (autovacuum_vacuum_scale_factor = 0.02, fillfactor = 80);',
      'ALTER TABLE IF EXISTS ONLY public.hand_history RESET (autovacuum_vacuum_cost_delay, fillfactor);',
      'ALTER TABLE public.table_seats ALTER COLUMN table_id SET STATISTICS 1000;',
      'ALTER TABLE public.tables ALTER status SET STATISTICS DEFAULT;',
      'ALTER TABLE public.club_members VALIDATE CONSTRAINT chk_club_members_role;',
      'ALTER TABLE public.cash_cluster_events',
      '  SET (autovacuum_vacuum_insert_scale_factor = 0.0, fillfactor = 90),',
      '  ALTER COLUMN game_id SET STATISTICS 500,',
      '  VALIDATE CONSTRAINT chk_cce_kind;',
      // Non-hot tables may run ordinary ALTER TABLE ADD COLUMN
      'ALTER TABLE public.mtt_designs ADD COLUMN subtitle text;',
      'ALTER TABLE smarter_private.tournaments ADD COLUMN internal_note text;',
      'COMMIT;',
    ].join('\n');
    expect(tableSizeAndLockFindings(NEW_FILE, allowedSql, PROD_LIKE_STATS)).toEqual([]);

    const refusedActions: Array<[string, string]> = [
      [
        'ADD COLUMN',
        "ALTER TABLE public.tournaments ADD COLUMN mtt_artwork jsonb NOT NULL DEFAULT '{}'::jsonb;",
      ],
      ['unqualified table ADD COLUMN', 'ALTER TABLE tournaments ADD COLUMN mtt_artwork jsonb;'],
      ['quoted table DROP COLUMN', 'ALTER TABLE "public"."tables" DROP COLUMN legacy_col;'],
      [
        'ALTER COLUMN TYPE',
        'ALTER TABLE public.table_seats ALTER COLUMN stack TYPE numeric(18,2);',
      ],
      [
        'ALTER COLUMN SET NOT NULL',
        'ALTER TABLE public.hand_history ALTER COLUMN table_id SET NOT NULL;',
      ],
      [
        'ADD CONSTRAINT',
        'ALTER TABLE public.hand_atomic_commits ADD CONSTRAINT chk_pos CHECK (hand_number > 0) NOT VALID;',
      ],
      [
        'DROP CONSTRAINT',
        'ALTER TABLE public.cash_cluster_events DROP CONSTRAINT IF EXISTS chk_old;',
      ],
      ['RENAME COLUMN', 'ALTER TABLE public.tournament_players RENAME COLUMN pos TO finish_pos;'],
      ['ENABLE TRIGGER', 'ALTER TABLE public.club_members ENABLE TRIGGER ALL;'],
      ['DISABLE TRIGGER', 'ALTER TABLE public.tournaments DISABLE TRIGGER guard_mtt_artwork;'],
      [
        'mixed safe + unsafe actions',
        'ALTER TABLE public.tournaments SET (fillfactor = 80), ADD COLUMN extra text;',
      ],
      [
        'trailing clause after SET (...)',
        'ALTER TABLE public.tournaments SET (fillfactor = 80) ADD COLUMN extra text;',
      ],
    ];

    for (const [label, ddl] of refusedActions) {
      const sql = `BEGIN;\n${ddl}\nCOMMIT;\n`;
      const findings = tableSizeAndLockFindings(NEW_FILE, sql, PROD_LIKE_STATS);
      expect(findings, label).toHaveLength(1);
      expect(findings[0].kind, label).toBe('hot-table-exclusive-ddl');
      expect(findings[0].reason, label).toContain('-- @install-window: daily-maintenance');
    }
  });

  it('Check 2: refuses non-concurrent DROP INDEX in ordinary migrations while allowing DROP INDEX CONCURRENTLY', () => {
    const badDrop1 = 'BEGIN;\nDROP INDEX public.idx_some_old_index;\nCOMMIT;\n';
    const badDrop2 = 'BEGIN;\nDROP INDEX IF EXISTS idx_a, public.idx_b CASCADE;\nCOMMIT;\n';
    expect(tableSizeAndLockFindings(NEW_FILE, badDrop1, PROD_LIKE_STATS)).toEqual([
      expect.objectContaining({
        kind: 'non-concurrent-drop-index',
        reason: expect.stringContaining('-- @install-window: daily-maintenance'),
      }),
    ]);
    expect(tableSizeAndLockFindings(NEW_FILE, badDrop2, PROD_LIKE_STATS)).toHaveLength(1);

    const concurrentDrop =
      'DROP INDEX CONCURRENTLY IF EXISTS public.idx_some_old_index;\nBEGIN;\nSELECT 1;\nCOMMIT;\n';
    expect(tableSizeAndLockFindings(NEW_FILE, concurrentDrop, PROD_LIKE_STATS)).toEqual([]);
  });

  it('Check 2: refuses DROP TABLE, TRUNCATE, LOCK TABLE, CREATE TRIGGER, and DROP TRIGGER on HOT_ACCESS_EXCLUSIVE_TABLES with no weak bypass', () => {
    const cases: Array<[string, string, string]> = [
      ['DROP TABLE single', 'DROP TABLE IF EXISTS public.tables CASCADE;', 'public.tables'],
      [
        'DROP TABLE multi',
        'DROP TABLE public.scratch_tmp, public.table_seats;',
        'public.table_seats',
      ],
      [
        'TRUNCATE',
        'TRUNCATE TABLE ONLY public.hand_history RESTART IDENTITY CASCADE;',
        'public.hand_history',
      ],
      [
        'TRUNCATE multi',
        'TRUNCATE public.scratch_tmp, cash_cluster_events;',
        'public.cash_cluster_events',
      ],
      [
        'LOCK TABLE',
        'LOCK TABLE public.tournaments IN ACCESS EXCLUSIVE MODE;',
        'public.tournaments',
      ],
      [
        'LOCK multi',
        'LOCK public.clubs, ONLY public.hand_atomic_commits IN SHARE MODE NOWAIT;',
        'public.hand_atomic_commits',
      ],
      [
        'CREATE TRIGGER',
        'CREATE TRIGGER guard_mtt_artwork BEFORE INSERT OR UPDATE OF mtt_artwork, club_id ON public.tournaments FOR EACH ROW EXECUTE FUNCTION smarter_private.mtt_artwork_write();',
        'public.tournaments',
      ],
      [
        'CREATE OR REPLACE CONSTRAINT TRIGGER with quoted "on" column',
        'CREATE OR REPLACE CONSTRAINT TRIGGER trg_tp AFTER UPDATE OF "on", status ON ONLY public.tournament_players FOR EACH ROW EXECUTE FUNCTION public.fn_x();',
        'public.tournament_players',
      ],
      [
        'DROP TRIGGER',
        'DROP TRIGGER IF EXISTS trg_cm ON public.club_members;',
        'public.club_members',
      ],
    ];

    for (const [label, stmt, expectedTable] of cases) {
      // Even if a migration adds a fake @hot-lock-ok comment, Check 2 MUST still refuse.
      const sql = `-- @hot-lock-ok: trying to bypass hot-table lock guard\nBEGIN;\n${stmt}\nCOMMIT;\n`;
      const findings = tableSizeAndLockFindings(NEW_FILE, sql, PROD_LIKE_STATS);
      expect(findings, label).toHaveLength(1);
      expect(findings[0], label).toMatchObject({
        kind: 'hot-table-exclusive-ddl',
        table: expectedTable,
      });
      expect(findings[0].reason, label).toContain('-- @install-window: daily-maintenance');
    }

    // Non-hot tables are allowed.
    const nonHotSql = [
      'BEGIN;',
      'DROP TABLE IF EXISTS public.scratch_table;',
      'TRUNCATE public.scratch_table;',
      'LOCK TABLE public.scratch_table IN ACCESS EXCLUSIVE MODE;',
      'CREATE TRIGGER trg_sched BEFORE INSERT ON public.tournament_schedules FOR EACH ROW EXECUTE FUNCTION public.fn_x();',
      'DROP TRIGGER IF EXISTS trg_sched ON public.tournament_schedules;',
      'CREATE EVENT TRIGGER ev_demo ON ddl_command_end EXECUTE FUNCTION public.fn_ev();',
      'COMMIT;',
    ].join('\n');
    expect(tableSizeAndLockFindings(NEW_FILE, nonHotSql, PROD_LIKE_STATS)).toEqual([]);
  });

  it('ignores DDL keywords inside comments, string literals, and dollar-quoted function bodies', () => {
    const sql = [
      '-- CREATE INDEX CONCURRENTLY idx_bad ON public.cash_cluster_events (id);',
      '/* ALTER TABLE public.tournaments ADD COLUMN bad text; DROP INDEX public.idx_x; */',
      'BEGIN;',
      "COMMENT ON TABLE public.tournaments IS 'DROP TABLE public.tournaments; ALTER TABLE public.tournaments ADD COLUMN x text;';",
      'CREATE OR REPLACE FUNCTION public.fn_safe() RETURNS void LANGUAGE plpgsql AS $fn$',
      'BEGIN',
      '  ALTER TABLE public.tournaments ADD COLUMN nope text;',
      '  DROP INDEX public.idx_nope;',
      '  CREATE TRIGGER t_nope AFTER INSERT ON public.tables FOR EACH ROW EXECUTE FUNCTION public.f();',
      'END $fn$;',
      'DO $probe$',
      'BEGIN',
      "  RAISE NOTICE 'LOCK TABLE public.hand_history;';",
      'END $probe$;',
      'COMMIT;',
    ].join('\n');
    expect(tableSizeAndLockFindings(NEW_FILE, sql, PROD_LIKE_STATS)).toEqual([]);
  });

  it('verdict() fails on table-size or hot-lock findings even when exact install succeeds, and stays backward-compatible when omitted', () => {
    const findings = tableSizeAndLockFindings(
      NEW_FILE,
      'BEGIN;\nALTER TABLE public.tournaments ADD COLUMN x text;\nCOMMIT;\n',
      PROD_LIKE_STATS
    );
    expect(findings).toHaveLength(1);

    const failVerdict = verdict(
      { outcome: 'installed' },
      { stale: [] },
      { findings: [] },
      { findings: [] },
      findings
    );
    expect(failVerdict.fail).toBe(true);
    expect(failVerdict.by).toBe('static');
    expect(failVerdict.reason).toContain('public.tournaments');
    expect(failVerdict.reason).toContain(TABLE_SIZE_AND_LOCK_GUARD_NAME);

    // 4-argument legacy callers still behave identically.
    expect(
      verdict({ outcome: 'installed' }, { stale: [] }, { findings: [] }, { findings: [] })
    ).toEqual({ fail: false, by: 'exact' });
  });

  it('migration-guards-before-merge.mjs rehearse reads CAPTURE_DIR/table-stats.json and fails/passes end-to-end', () => {
    const dir = mkdtempSync(join(tmpdir(), 'table-size-lock-rehearse-'));
    try {
      const capDir = join(dir, 'capture');
      mkdirSync(capDir, { recursive: true });
      writeFileSync(
        join(capDir, 'guards-catalog.tsv'),
        `1\tpublic.fn_dummy()\t${'a'.repeat(32)}\n`
      );
      writeFileSync(join(capDir, 'guards-public.tsv'), `1\t${'a'.repeat(32)}\n`);
      writeFileSync(join(capDir, 'guards-hex.tsv'), '');
      writeFileSync(join(capDir, 'guards-hex-public.tsv'), '');
      writeFileSync(
        join(capDir, 'guards-event-triggers.tsv'),
        'ab_ca_money_rpc_registered\tddl_command_end\tpublic.fn_ca_money_rpc_registry_guard()\tpublic\tCREATE FUNCTION\n'
      );
      writeFileSync(join(capDir, 'guards-copy-ca_money_rpc_registry.txt'), '');
      writeFileSync(join(capDir, 'guards-copy-function_body_lineage.txt'), '');
      writeFileSync(
        join(capDir, 'table-stats.json'),
        JSON.stringify([
          {
            schemaname: 'public',
            relname: 'cash_cluster_events',
            est_rows: 110_000_000,
            rel_bytes: 5_439_498 * 8192,
            rel_pages: 5_439_498,
          },
          {
            schemaname: 'public',
            relname: 'tables',
            est_rows: 5_000,
            rel_bytes: 2_500 * 8192,
            rel_pages: 2_500,
          },
        ])
      );

      const fakePsql = join(dir, 'fake-psql.mjs');
      writeFileSync(
        fakePsql,
        `import { readFileSync } from 'node:fs';
const sql = readFileSync(0, 'utf8');
if (sql.includes('CA_REHEARSAL_SEEDED')) {
  process.stdout.write('NOTICE:  CA_REHEARSAL_SEEDED=public.profiles\\n');
}
process.exit(0);
`
      );

      const runCase = (label: string, migName: string, sql: string) => {
        const work = join(dir, label);
        const migDir = join(work, 'mig');
        const evDir = join(work, 'evidence');
        mkdirSync(migDir, { recursive: true });
        writeFileSync(join(migDir, migName), sql);
        writeFileSync(join(work, 'installed.txt'), '');
        writeFileSync(join(work, 'changed.txt'), `supabase/migrations/${migName}\n`);
        const res = spawnSync(
          process.execPath,
          [join(ROOT, 'scripts/ci/migration-guards-before-merge.mjs'), 'rehearse'],
          {
            encoding: 'utf8',
            env: {
              ...process.env,
              REHEARSAL_PSQL: `${process.execPath} ${fakePsql}`,
              REHEARSAL_ADMIN_PSQL: `${process.execPath} ${fakePsql}`,
              MIG_DIR: migDir,
              INSTALLED: join(work, 'installed.txt'),
              CHANGED: join(work, 'changed.txt'),
              CAPTURE_DIR: capDir,
              EVIDENCE: evDir,
              MIN_CAPTURED_FUNCTIONS: '1',
              GITHUB_STEP_SUMMARY: '',
            },
          }
        );
        return {
          status: res.status,
          summary: readFileSync(join(evDir, 'summary.md'), 'utf8'),
        };
      };

      const badLargeIndex = runCase(
        'bad-large-index',
        '20261216220010_large_idx.sql',
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cce_bad ON public.cash_cluster_events (game_id);\nBEGIN;\nSELECT 1;\nCOMMIT;\n'
      );
      expect(badLargeIndex.status, badLargeIndex.summary).toBe(1);
      expect(badLargeIndex.summary).toContain('loaded 2 tables from table-stats.json');
      expect(badLargeIndex.summary).toContain('public.cash_cluster_events');
      expect(badLargeIndex.summary).toContain('5439498');
      expect(badLargeIndex.summary).toContain('**FAIL** (decided by the static half)');

      const badHotLock = runCase(
        'bad-hot-lock',
        '20261216220011_hot_lock.sql',
        'BEGIN;\nALTER TABLE public.tournaments ADD COLUMN mtt_badge text;\nCOMMIT;\n'
      );
      expect(badHotLock.status, badHotLock.summary).toBe(1);
      expect(badHotLock.summary).toContain('public.tournaments');
      expect(badHotLock.summary).toContain('-- @install-window: daily-maintenance');

      const goodAutovacuum = runCase(
        'good-autovacuum',
        '20261216220012_safe_autovac.sql',
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_small ON public.tables (club_id);\nBEGIN;\nALTER TABLE public.tournaments SET (autovacuum_vacuum_scale_factor = 0.02);\nCOMMIT;\n'
      );
      expect(goodAutovacuum.status, goodAutovacuum.summary).toBe(0);
      expect(goodAutovacuum.summary).toContain('ok (decided by the exact half)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('causes zero retroactive findings across all existing migrations in supabase/migrations/', () => {
    const files = readdirSync(MIG_DIR)
      .filter((f) => /^\d{14}_[a-z0-9_]+\.sql$/.test(f))
      .sort();
    expect(files.length).toBeGreaterThan(500);
    for (const f of files) {
      const sql = readFileSync(join(MIG_DIR, f), 'utf8');
      expect(tableSizeAndLockFindings(f, sql, PROD_LIKE_STATS), f).toEqual([]);
    }
  });
});
