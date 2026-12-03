/**
 * Unit cases for scripts/ci/check-migration-live-table-locks.mjs: every
 * writer-blocking kind on a live relation is refused, the light forms and the
 * daily-window exemption pass, and comments, string literals and function
 * bodies never read as statements. Law: tests/a-merged-migration-never-locks-a-live-table-during-play.law.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  checkMigration,
  isShareUpdateExclusiveForm,
  maskExecuted,
} from '../../scripts/ci/check-migration-live-table-locks.mjs';

const wrap = (body: string) => `BEGIN;\nSET LOCAL lock_timeout = '1s';\n${body}\nCOMMIT;\n`;
const judge = (body: string, options = {}) => checkMigration('fixture.sql', wrap(body), options);
const outcome = (body: string, options = {}) => judge(body, options).outcome;

const DRAFT_2026_12_02 =
  'DROP TRIGGER IF EXISTS trg_hand_submission_disposition_close_unreachable ON smarter_private.hand_submission_dispositions; ' +
  'CREATE TRIGGER trg_hand_submission_disposition_close_unreachable AFTER INSERT ON smarter_private.hand_submission_dispositions ' +
  'FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_trg_disposition_close_unreachable_alert();';

describe('the 2026-12-02 draft', () => {
  it('is refused on both statements, naming the file, line, relation and remedy material', () => {
    const r = judge(DRAFT_2026_12_02);
    expect(r.outcome).toBe('refuse');
    expect(r.findings.map((f) => f.kind)).toEqual(['DROP TRIGGER', 'CREATE TRIGGER']);
    for (const f of r.findings) {
      expect(f.relation).toBe('smarter_private.hand_submission_dispositions');
      expect(f.line).toBe(3);
      expect(f.statement).toMatch(/hand_submission_dispositions/);
    }
  });

  it('passes once it declares the daily maintenance window', () => {
    const sql = `-- @install-window: daily-maintenance\n${wrap(DRAFT_2026_12_02)}`;
    expect(checkMigration('fixture.sql', sql).outcome).toBe('exempt');
  });
});

describe('every writer-blocking kind on a live relation is refused', () => {
  const live = [
    ['ALTER TABLE ADD COLUMN', 'ALTER TABLE public.tables ADD COLUMN x int;'],
    ['ALTER TABLE unqualified hot', 'ALTER TABLE tables ADD COLUMN x int;'],
    ['ALTER TABLE quoted', 'ALTER TABLE "smarter_private" . "hand_permits" ADD COLUMN x int;'],
    ['ALTER TABLE ENABLE TRIGGER', 'ALTER TABLE public.table_seats ENABLE TRIGGER trg_x;'],
    ['ALTER TABLE DISABLE TRIGGER', 'ALTER TABLE public.table_seats DISABLE TRIGGER ALL;'],
    [
      'ALTER TABLE mixed light and heavy',
      'ALTER TABLE public.clubs VALIDATE CONSTRAINT c, ADD COLUMN y int;',
    ],
    [
      'ALTER TABLE SET mixed params',
      'ALTER TABLE public.clubs SET (fillfactor = 80, user_catalog_table = true);',
    ],
    [
      'ALTER TABLE ENABLE RLS',
      'ALTER TABLE smarter_private.hand_permits ENABLE ROW LEVEL SECURITY;',
    ],
    ['DROP TABLE', 'DROP TABLE IF EXISTS smarter_private.hand_permits;'],
    ['DROP TABLE list', 'DROP TABLE public.zz_cold, public.hand_history CASCADE;'],
    ['TRUNCATE', 'TRUNCATE public.table_hole_cards;'],
    [
      'TRUNCATE TABLE',
      'TRUNCATE TABLE smarter_private.hand_submission_dispositions RESTART IDENTITY;',
    ],
    [
      'CREATE TRIGGER',
      'CREATE TRIGGER t AFTER UPDATE ON public.clubs FOR EACH ROW EXECUTE FUNCTION f();',
    ],
    [
      'CREATE OR REPLACE TRIGGER',
      'CREATE OR REPLACE TRIGGER t BEFORE INSERT ON smarter_private.x FOR EACH ROW EXECUTE FUNCTION f();',
    ],
    [
      'CREATE CONSTRAINT TRIGGER',
      'CREATE CONSTRAINT TRIGGER t AFTER INSERT ON public.tables DEFERRABLE FOR EACH ROW EXECUTE FUNCTION f();',
    ],
    ['DROP TRIGGER', 'DROP TRIGGER t ON public.wallets;'],
    ['ALTER TRIGGER', 'ALTER TRIGGER t ON public.wallets RENAME TO u;'],
    ['CREATE INDEX', 'CREATE INDEX ix ON public.hand_history (created_at);'],
    [
      'CREATE UNIQUE INDEX',
      'CREATE UNIQUE INDEX IF NOT EXISTS ix ON smarter_private.hand_permits (a);',
    ],
    ['DROP INDEX in a live schema', 'DROP INDEX smarter_private.ix_permits;'],
    ['REINDEX TABLE', 'REINDEX TABLE public.tables;'],
    ['REINDEX SCHEMA', 'REINDEX SCHEMA smarter_private;'],
    ['CLUSTER', 'CLUSTER public.tables USING tables_pkey;'],
    ['VACUUM FULL', 'VACUUM FULL public.hand_history;'],
    ['VACUUM (FULL)', 'VACUUM (FULL, ANALYZE) smarter_private.hand_permits;'],
    ['REFRESH MATERIALIZED VIEW', 'REFRESH MATERIALIZED VIEW smarter_private.mv_x;'],
    ['LOCK TABLE default mode', 'LOCK TABLE public.clubs;'],
    ['LOCK TABLE SHARE', 'LOCK TABLE public.clubs IN SHARE MODE;'],
    ['LOCK TABLE EXCLUSIVE', 'LOCK public.tables IN EXCLUSIVE MODE NOWAIT;'],
    ['CREATE RULE', 'CREATE RULE r AS ON INSERT TO public.tables DO INSTEAD NOTHING;'],
    ['DROP RULE', 'DROP RULE IF EXISTS r ON public.tables;'],
    ['CREATE POLICY', 'CREATE POLICY p ON public.profiles FOR SELECT USING (true);'],
    ['ALTER POLICY', 'ALTER POLICY p ON public.profiles USING (false);'],
    ['DROP POLICY', 'DROP POLICY IF EXISTS p ON smarter_private.hand_permits;'],
    [
      'ALTER TABLE ... REFERENCES a hot table',
      'ALTER TABLE public.zz_cold ADD CONSTRAINT f FOREIGN KEY (t) REFERENCES public.tournaments(id);',
    ],
    [
      'CREATE TABLE ... REFERENCES a hot table',
      'CREATE TABLE public.zz_new (t uuid REFERENCES public.tournaments(id));',
    ],
    [
      'CREATE TABLE in a live schema REFERENCES a live table',
      'CREATE TABLE smarter_private.zz_new (p bigint REFERENCES smarter_private.hand_permits(id));',
    ],
    [
      'CREATE TABLE PARTITION OF',
      'CREATE TABLE public.zz_part PARTITION OF public.hand_history FOR VALUES FROM (1) TO (2);',
    ],
  ] as const;
  for (const [name, sql] of live)
    it(name, () => {
      expect(outcome(sql)).toBe('refuse');
    });
});

describe('the forms that block no reader or writer pass', () => {
  const ok = [
    ['CREATE INDEX CONCURRENTLY', 'CREATE INDEX CONCURRENTLY ix ON public.hand_history (a);'],
    ['DROP INDEX CONCURRENTLY', 'DROP INDEX CONCURRENTLY smarter_private.ix;'],
    ['REINDEX CONCURRENTLY', 'REINDEX TABLE CONCURRENTLY public.tables;'],
    [
      'REFRESH MATERIALIZED VIEW CONCURRENTLY',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY smarter_private.mv;',
    ],
    ['VALIDATE CONSTRAINT', 'ALTER TABLE public.tables VALIDATE CONSTRAINT c;'],
    ['SET STATISTICS', 'ALTER TABLE public.tables ALTER COLUMN a SET STATISTICS 500;'],
    [
      'autovacuum storage parameters',
      'ALTER TABLE public.hand_history SET (autovacuum_vacuum_scale_factor = 0.01, toast.autovacuum_enabled = true, fillfactor = 80);',
    ],
    ['RESET autovacuum', 'ALTER TABLE public.hand_history RESET (autovacuum_vacuum_scale_factor);'],
    ['CLUSTER ON', 'ALTER TABLE public.tables CLUSTER ON tables_pkey;'],
    ['LOCK TABLE ROW EXCLUSIVE', 'LOCK TABLE public.clubs IN ROW EXCLUSIVE MODE;'],
    [
      'LOCK TABLE SHARE UPDATE EXCLUSIVE',
      'LOCK TABLE public.clubs IN SHARE UPDATE EXCLUSIVE MODE;',
    ],
    [
      'a cold public table',
      'ALTER TABLE public.zz_cold ADD COLUMN x int; CREATE TRIGGER t AFTER INSERT ON public.zz_cold FOR EACH ROW EXECUTE FUNCTION f();',
    ],
    [
      'another schema',
      'ALTER TABLE analytics.tables ADD COLUMN x int; DROP TABLE archive.hand_history;',
    ],
    [
      'CREATE TABLE new in a live schema, then its index, trigger and RLS',
      'CREATE TABLE smarter_private.zz_new (id bigint PRIMARY KEY, c uuid REFERENCES public.zz_cold(id)); CREATE INDEX ix ON smarter_private.zz_new (c); CREATE TRIGGER t AFTER INSERT ON smarter_private.zz_new FOR EACH ROW EXECUTE FUNCTION f(); ALTER TABLE smarter_private.zz_new ENABLE ROW LEVEL SECURITY;',
    ],
    [
      'a self reference on a new table',
      'CREATE TABLE smarter_private.zz_tree (id bigint PRIMARY KEY, parent bigint REFERENCES smarter_private.zz_tree(id));',
    ],
    [
      'CREATE OR REPLACE FUNCTION',
      'CREATE OR REPLACE FUNCTION smarter_private.fn_x() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;',
    ],
    ['a temp table', 'CREATE TEMP TABLE zz (t uuid REFERENCES public.tournaments(id));'],
    [
      'GRANT and REVOKE',
      'GRANT SELECT ON public.tables TO service_role; REVOKE ALL ON smarter_private.hand_permits FROM anon;',
    ],
    [
      'DML',
      "INSERT INTO smarter_private.hand_permits (a) VALUES ('x'); UPDATE public.tables SET a = 1 WHERE id = 2;",
    ],
  ] as const;
  for (const [name, sql] of ok)
    it(name, () => {
      expect(judge(sql)).toMatchObject({ outcome: 'pass', findings: [] });
    });
});

describe('text that is never executed is never read as a statement', () => {
  it('ignores line and block comments', () => {
    expect(
      outcome(
        '-- DROP TRIGGER t ON public.tables;\n/* ALTER TABLE public.tables ADD x int; /* nested */ */ SELECT 1;'
      )
    ).toBe('pass');
  });
  it('ignores string literals, escaped quotes included', () => {
    expect(
      outcome(
        "SELECT 'DROP TRIGGER t ON public.tables', E'it\\'s ALTER TABLE public.clubs ADD x int';"
      )
    ).toBe('pass');
  });
  it('ignores a function body (dollar quoted, any tag)', () => {
    const sql =
      "CREATE OR REPLACE FUNCTION smarter_private.fn_y() RETURNS void LANGUAGE plpgsql AS $fn$\nBEGIN\n  EXECUTE 'ALTER TABLE public.tables ADD x int';\n  TRUNCATE public.tables;\nEND $fn$;\n" +
      'COMMENT ON FUNCTION smarter_private.fn_y() IS $c$ DROP TABLE public.tables $c$;';
    expect(outcome(sql)).toBe('pass');
  });
  it('the mask keeps every offset so line numbers are file lines', () => {
    const src = "-- a\nSELECT 'x';\n";
    expect(maskExecuted(src).masked).toHaveLength(src.length);
  });
});

describe('DO blocks and dynamic SQL', () => {
  it('reads a statement written directly in a DO block', () => {
    expect(
      outcome(
        'DO $$ BEGIN IF true THEN ALTER TABLE public.tables ADD COLUMN x int; END IF; END $$;'
      )
    ).toBe('refuse');
  });
  it('reads the literal an EXECUTE runs', () => {
    const r = judge(
      "DO $$ BEGIN EXECUTE 'DROP TRIGGER t ON smarter_private.hand_permits'; END $$;"
    );
    expect(r.outcome).toBe('refuse');
    expect(r.findings[0].dynamic).toBe(true);
  });
  it('reads an EXECUTE format() with a literal relation', () => {
    expect(
      outcome(
        "DO $$ BEGIN EXECUTE format('ALTER TABLE public.clubs ADD COLUMN %I int', 'x'); END $$;"
      )
    ).toBe('refuse');
  });
  it('reads the assignment to the variable an EXECUTE names', () => {
    expect(
      outcome("DO $$ DECLARE q text; BEGIN q := 'TRUNCATE public.wallets'; EXECUTE q; END $$;")
    ).toBe('refuse');
  });
  it('a relation built at run time is could-not-tell, never a pass', () => {
    const r = judge(
      "DO $$ DECLARE t text := 'tables'; BEGIN EXECUTE format('ALTER TABLE public.%I ADD COLUMN x int', t); END $$;"
    );
    expect(r.outcome).toBe('unknown');
  });
  it('a cold dynamic target passes', () => {
    expect(
      outcome("DO $$ BEGIN EXECUTE 'ALTER TABLE public.zz_cold ADD COLUMN x int'; END $$;")
    ).toBe('pass');
  });
});

describe('could not tell', () => {
  it('an unqualified name under a search_path that includes a live schema', () => {
    expect(
      outcome(
        'SET LOCAL search_path = smarter_private, public;\nALTER TABLE hand_permits ADD COLUMN x int;'
      )
    ).toBe('unknown');
  });
  it('a DROP INDEX whose table no migration names', () => {
    expect(outcome('DROP INDEX public.ix_unknown_anywhere;', { resolveIndex: () => [] })).toBe(
      'unknown'
    );
  });
  it('a DROP INDEX resolved to a hot table is refused, to a cold one passes', () => {
    expect(outcome('DROP INDEX public.ix_a;', { resolveIndex: () => ['public.tables'] })).toBe(
      'refuse'
    );
    expect(outcome('DROP INDEX public.ix_a;', { resolveIndex: () => ['public.zz_cold'] })).toBe(
      'pass'
    );
  });
  it('a declared lock target settles an unreadable statement either way', () => {
    const dyn =
      "DO $$ DECLARE t text := 'zz'; BEGIN EXECUTE format('ALTER TABLE public.%I ADD COLUMN x int', t); END $$;";
    expect(
      checkMigration('f.sql', `-- @ddl-lock-targets: public.zz_cold\n${wrap(dyn)}`).outcome
    ).toBe('pass');
    expect(
      checkMigration('f.sql', `-- @ddl-lock-targets: public.tables\n${wrap(dyn)}`).outcome
    ).toBe('refuse');
  });
  it('a malformed declaration is refused', () => {
    expect(
      checkMigration('f.sql', `-- @ddl-lock-targets: tables\n${wrap('SELECT 1;')}`).outcome
    ).toBe('refuse');
  });
  it('CREATE TABLE IF NOT EXISTS does not prove a live-schema table is new', () => {
    expect(
      outcome(
        'CREATE TABLE IF NOT EXISTS smarter_private.zz (id int); CREATE INDEX ix ON smarter_private.zz (id);'
      )
    ).toBe('refuse');
  });
});

describe('isShareUpdateExclusiveForm', () => {
  it('accepts only the SHARE UPDATE EXCLUSIVE subcommands', () => {
    expect(isShareUpdateExclusiveForm('VALIDATE CONSTRAINT c')).toBe(true);
    expect(isShareUpdateExclusiveForm('SET (autovacuum_enabled = false)')).toBe(true);
    expect(isShareUpdateExclusiveForm('SET (toast_tuple_target = 128)')).toBe(false);
    expect(isShareUpdateExclusiveForm('SET LOGGED')).toBe(false);
    expect(isShareUpdateExclusiveForm('ADD COLUMN x int')).toBe(false);
  });
});
