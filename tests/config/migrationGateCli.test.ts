import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { test, expect } from 'vitest';
const gate = path.resolve(__dirname, '../../scripts/ci/check-migrations-applied.mjs');
function cli(dir: string, command: string, args: string[], overrides: NodeJS.ProcessEnv = {}) {
  // Git hooks export the invoking repository's GIT_DIR and related state.
  // These subprocesses belong exclusively to disposable fixture repositories.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
  );
  return spawnSync(command, args, {
    cwd: dir,
    encoding: 'utf8',
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', HUSKY: '0', ...overrides },
  });
}
function git(dir: string, args: string[]) {
  const r = cli(dir, 'git', args);
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim();
}
function put(p: string, text: string) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}
function commit(dir: string, message: string) {
  git(dir, ['add', '.']);
  git(dir, [
    '-c',
    'user.name=Gate Test',
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    message,
  ]);
  return git(dir, ['rev-parse', 'HEAD']);
}

// A new owning definition can include older functions known only to fragments.
// Their installed-state promises must still be checked without turning the
// unrelated new objects into claims that they were installed before merge.
for (const c of [
  { name: 'no connection configured', observed: null, exit: 0 },
  {
    name: 'promised objects observed',
    observed: 'f:existing_notice\nt:existing_receipts\n',
    exit: 0,
  },
  { name: 'promised function absent', observed: 't:existing_receipts\n', exit: 1 },
  { name: 'promised table absent', observed: 'f:existing_notice\n', exit: 1 },
  { name: 'configured database unreadable', observed: '', exit: 2 },
]) {
  test(`new migration and historical fragment promises: ${c.name}`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-mixed-pending-'));
    try {
      put(
        path.join(dir, 'scripts/ci/supabase-schema-manifest.json'),
        JSON.stringify({ tables: ['config'], functions: [] })
      );
      put(
        path.join(dir, 'scripts/ci/supabase-columns-manifest.json'),
        JSON.stringify({ columns: { config: ['id'] } })
      );
      put(
        path.join(dir, 'scripts/ci/schema-manifest.d/already-live.json'),
        JSON.stringify({ functions: ['existing_notice'], tables: ['existing_receipts'] })
      );
      git(dir, ['init', '-q']);
      const before = commit(dir, 'historical manifest promises');
      put(
        path.join(dir, 'supabase/migrations/20261210191912_new_notice.sql'),
        `CREATE FUNCTION public.new_notice() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
CREATE FUNCTION smarter_private.new_recipient() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
CREATE TABLE smarter_private.new_receipt(id int);
CREATE OR REPLACE FUNCTION public.existing_notice() RETURNS int LANGUAGE sql AS $$ SELECT 2 $$;
CREATE TABLE IF NOT EXISTS public.existing_receipts(id int);
ALTER TABLE public.config ADD COLUMN new_setting boolean;
`
      );
      commit(dir, 'new owning migration');

      const capture = path.join(dir, 'asked.sql');
      const psql = path.join(dir, 'bin/psql');
      put(
        psql,
        `#!/usr/bin/env node
require('node:fs').writeFileSync(process.env.MIGRATION_GATE_QUERY_CAPTURE, process.argv.slice(2).join('\\n'));
process.stdout.write(${JSON.stringify(c.observed ?? '')});
process.exit(${c.exit === 2 ? 2 : 0});
`
      );
      fs.chmodSync(psql, 0o755);
      const result = cli(dir, process.execPath, [gate, before], {
        PATH: path.join(dir, 'bin') + path.delimiter + process.env.PATH,
        SUPABASE_DB_URL: c.observed === null ? '' : 'postgresql://synthetic.invalid/gate_fixture',
        DATABASE_URL: '',
        MIGRATION_GATE_QUERY_CAPTURE: capture,
      });
      const output = result.stdout + '\n' + result.stderr;
      expect(result.status, output).toBe(c.exit);
      expect(output).toContain(
        '0 missing installed declaration(s); 2 declared by a fragment only; 1 pending protected-main installation'
      );
      expect(output).toContain('PENDING PROTECTED-MAIN INSTALLATION, NOT INSTALLED');
      expect(output).not.toContain(
        'every object these migrations declare exists in the live schema'
      );
      if (c.observed === null) {
        expect(output).toContain('NOTHING HAS ASKED PRODUCTION');
        expect(output).toContain('function existing_notice');
        expect(output).toContain('table/view existing_receipts');
        expect(fs.existsSync(capture)).toBe(false);
      } else {
        const query = fs.readFileSync(capture, 'utf8');
        expect(query).toContain("'existing_notice'");
        expect(query).toContain("'existing_receipts'");
        expect(query).not.toMatch(/new_notice|new_recipient|new_receipt|new_setting/);
        if (c.exit === 0) {
          expect(output).toContain(
            'asked production: all 2 fragment-declared object(s) are really there'
          );
          expect(output).toContain('No installation inferred');
        } else if (c.exit === 1) {
          expect(output).toContain(
            "THE LIVE DATABASE DOES NOT HAVE WHAT THIS BRANCH'S FRAGMENT PROMISED"
          );
          expect(output).toContain(
            c.name.includes('function')
              ? 'function existing_notice'
              : 'table/view existing_receipts'
          );
        } else {
          expect(output).toContain('COULD NOT ASK THE DATABASE');
          expect(output).toContain('This is not a pass');
        }
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

for (const kind of [
  'ordinary',
  'historical',
  'modified existing version',
  'renamed existing version',
]) {
  test(`pending installation admission: ${kind}`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-pending-admission-'));
    try {
      put(
        path.join(dir, 'scripts/ci/supabase-schema-manifest.json'),
        '{"tables":[],"functions":[]}'
      );
      const version = kind === 'historical' ? '20261024000000' : '20261210000000';
      const migration = path.join(dir, `supabase/migrations/${version}_probe.sql`);
      const prior =
        kind === 'renamed existing version'
          ? path.join(dir, `supabase/migrations/${version}_old_name.sql`)
          : migration;
      if (kind.includes('existing version')) put(prior, '-- existing migration version\n');
      git(dir, ['init', '-q']);
      const before = commit(dir, 'baseline');
      if (kind === 'renamed existing version') fs.unlinkSync(prior);
      put(
        migration,
        'CREATE FUNCTION public.never_installed() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\n'
      );
      commit(dir, 'new declaration');
      const result = cli(dir, process.execPath, [gate, before], {
        SUPABASE_DB_URL: '',
        DATABASE_URL: '',
      });
      const output = result.stdout + '\n' + result.stderr;
      expect(result.status, output).toBe(kind === 'ordinary' ? 0 : 1);
      if (kind === 'ordinary') {
        expect(output).toContain('1 pending protected-main installation');
        expect(output).toContain('No installation inferred');
      } else {
        expect(output).toContain('1 missing installed declaration(s)');
        expect(output).toContain('0 pending protected-main installation');
        expect(output).toContain('function never_installed');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
const cases = [
  {
    name: 'valid_daily_window_is_queued_without_claiming_installation',
    prior: '-- baseline',
    now: '-- @install-window: daily-maintenance\nBEGIN;\nCREATE TABLE public.future_game(id int);\nCOMMIT;\n',
    tables: [],
    columns: {},
    expected: 0,
    output: 'QUEUED, NOT INSTALLED',
  },
  {
    name: 'unknown_window_is_not_an_exemption',
    prior: '-- baseline',
    now: '-- @install-window: nightly\nBEGIN;\nCREATE TABLE public.future_game(id int);\nCOMMIT;\n',
    tables: [],
    columns: {},
    expected: 2,
  },
  {
    name: 'unsafe_daily_window_is_not_an_exemption',
    prior: '-- baseline',
    now: '-- @install-window: daily-maintenance\nBEGIN;\nSELECT pg_sleep(30);\nCREATE TABLE public.future_game(id int);\nCOMMIT;\n',
    tables: [],
    columns: {},
    expected: 2,
  },
  {
    name: 'unsupported_changed_drop_still_fails_closed',
    prior: '-- baseline',
    now: 'DROP TABLE other.x;',
    tables: [],
    columns: {},
    expected: 2,
  },
  {
    name: 'older_declaration_retired_by_a_migration_already_on_main',
    prior: '-- baseline',
    now: 'CREATE FUNCTION public.old_game() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    history: { '20260913000000_retire.sql': 'DROP FUNCTION public.old_game();' },
    tables: [],
    functions: [],
    columns: {},
    expected: 0,
  },
  {
    name: 'older_column_renamed_by_a_migration_already_on_main',
    prior: '-- baseline',
    now: 'ALTER TABLE public.config ADD COLUMN free_spin boolean;',
    history: {
      '20260913000000_rename.sql':
        'ALTER TABLE public.config RENAME COLUMN free_spin TO welcome_spin;',
    },
    tables: ['config'],
    columns: { config: ['welcome_spin'] },
    expected: 0,
  },
  {
    name: 'earlier_drop_cannot_hide_new_missing_function',
    prior: '-- baseline',
    now: 'CREATE FUNCTION public.game() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    history: { '20260911000000_retire.sql': 'DROP FUNCTION public.game();' },
    tables: [],
    functions: [],
    columns: {},
    expected: 1,
  },
  {
    name: 'later_recreation_still_requires_the_function_to_exist',
    prior: '-- baseline',
    now: 'CREATE FUNCTION public.game() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    history: {
      '20260913000000_recreate.sql':
        'DROP FUNCTION public.game(); CREATE FUNCTION public.game() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    },
    tables: [],
    functions: [],
    columns: {},
    expected: 1,
  },
  {
    name: 'historical_retirement_does_not_hide_a_different_missing_function',
    prior: '-- baseline',
    now: 'CREATE FUNCTION public.new_game() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    history: {
      '20260913000000_retire.sql':
        'DROP FUNCTION public.old_game(); CREATE TABLE other.outside_scope(id int);',
    },
    tables: [],
    functions: [],
    columns: {},
    expected: 1,
  },
  {
    name: 'commented_retirement_does_not_hide_missing_function',
    prior: '-- baseline',
    now: 'CREATE FUNCTION public.game() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    history: { '20260913000000_comment.sql': '-- DROP FUNCTION public.game();' },
    tables: [],
    functions: [],
    columns: {},
    expected: 1,
  },
  {
    name: 'temporary_helper_is_not_a_persistent_manifest_object',
    prior: '-- baseline',
    now: `CREATE FUNCTION pg_temp.patch() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
          DROP FUNCTION pg_temp.patch();
          CREATE FUNCTION public.game() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;`,
    tables: [],
    functions: ['game'],
    columns: {},
    expected: 0,
  },
  {
    name: 'temporary_drop_does_not_hide_missing_persistent_function',
    prior: '-- baseline',
    now: `CREATE FUNCTION pg_temp.game() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
          DROP FUNCTION pg_temp.game();
          CREATE FUNCTION public.game() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;`,
    tables: [],
    functions: [],
    columns: {},
    expected: 1,
  },
  {
    name: 'temporary_objects_do_not_disable_other_schema_rejection',
    prior: '-- baseline',
    now: 'CREATE TABLE pg_temp.x(id int); CREATE TABLE other.x(id int);',
    tables: [],
    columns: {},
    expected: 2,
  },
  {
    name: 'unicode_upper_function_missing',
    prior: '-- baseline',
    now: 'CREATE FUNCTION smarter_private.CAFÉ() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    tables: [],
    functions: ['smarter_private."café"'],
    columns: {},
    expected: 1,
  },
  {
    name: 'unicode_upper_function_present',
    prior: '-- baseline',
    now: 'CREATE FUNCTION smarter_private.CAFÉ() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    tables: [],
    functions: ['smarter_private."cafÉ"'],
    columns: {},
    expected: 0,
  },
  {
    name: 'unicode_upper_column_missing',
    prior: '-- baseline',
    now: 'ALTER TABLE public.a ADD COLUMN CAFÉ int;',
    tables: ['a'],
    columns: { a: ['café'] },
    expected: 1,
  },
  {
    name: 'unicode_upper_column_present',
    prior: '-- baseline',
    now: 'ALTER TABLE public.a ADD COLUMN CAFÉ int;',
    tables: ['a'],
    columns: { a: ['cafÉ'] },
    expected: 0,
  },
  {
    name: 'quoted_upper_identity_preserved',
    prior: '-- baseline',
    now: 'CREATE TABLE smarter_private."CAFÉ"(id int);',
    tables: ['smarter_private."CAFÉ"'],
    columns: {},
    expected: 0,
  },
  {
    name: 'missing_private_control',
    prior: '-- baseline\n',
    now: 'CREATE TABLE smarter_private.missing(id int);',
    tables: [],
    columns: {},
    expected: 1,
  },
  {
    name: 'private_create_drop_control',
    prior: '-- baseline\n',
    now: 'CREATE TABLE smarter_private.transient(id int); DROP TABLE smarter_private.transient;',
    tables: [],
    columns: {},
    expected: 0,
  },
  {
    name: 'unsupported_schema_control',
    prior: '-- baseline\n',
    now: 'CREATE TABLE other.x(id int);',
    tables: [],
    columns: {},
    expected: 2,
  },
  {
    name: 'column_dot_collision',
    prior: 'ALTER TABLE public."a.b" ADD COLUMN c int;',
    now: 'ALTER TABLE public."a.b" ADD COLUMN c int; ALTER TABLE public.a ADD COLUMN "b.c" int;',
    tables: ['a.b', 'a'],
    columns: { 'a.b': ['c'], a: ['id'] },
    expected: 1,
  },
  {
    name: 'unicode_function_skipped',
    prior: '-- baseline\n',
    now: 'CREATE FUNCTION smarter_private.café() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    tables: [],
    columns: {},
    expected: 1,
  },
  {
    name: 'unicode_schema_truncated',
    prior: '-- baseline\n',
    now: 'CREATE TABLE otheré.x(id int);',
    tables: ['other'],
    columns: { other: ['id'] },
    expected: 2,
  },
  {
    name: 'quoted_text_phantom_drop',
    prior: '-- baseline\n',
    now: 'CREATE TABLE smarter_private.missing(id int); COMMENT ON TABLE public."DROP TABLE smarter_private.missing" IS \'note\';',
    tables: ['DROP TABLE smarter_private.missing'],
    columns: {},
    expected: 1,
  },
  {
    name: 'unicode_table_present',
    prior: '-- baseline',
    now: 'CREATE TABLE smarter_private.café(id int);',
    tables: ['smarter_private."café"'],
    columns: {},
    expected: 0,
  },
  {
    name: 'unicode_function_present',
    prior: '-- baseline',
    now: 'CREATE FUNCTION smarter_private.café() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    tables: [],
    functions: ['smarter_private."café"'],
    columns: {},
    expected: 0,
  },
  {
    name: 'quoted_escape_phantom_drop',
    prior: '-- baseline',
    now: 'CREATE TABLE smarter_private.missing(id int); COMMENT ON TABLE public."x""DROP TABLE smarter_private.missing" IS NULL ;',
    tables: [],
    columns: {},
    expected: 1,
  },
  {
    name: 'unicode_column_missing',
    prior: '-- baseline',
    now: 'ALTER TABLE public.a ADD COLUMN café int;',
    tables: ['a'],
    columns: { a: ['caf'] },
    expected: 1,
  },
  {
    name: 'quoted_dot_present',
    prior: 'ALTER TABLE public."a.b" ADD COLUMN c int;',
    now: 'ALTER TABLE public."a.b" ADD COLUMN c int; ALTER TABLE public.a ADD COLUMN "b.c" int;',
    tables: ['a.b', 'a'],
    columns: { 'a.b': ['c'], a: ['b.c'] },
    expected: 0,
  },
];

for (const c of cases)
  test(c.name, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-gate-cli-'));
    try {
      const migration = path.join(dir, 'supabase/migrations/20260912000000_probe.sql');
      put(migration, c.prior);
      if ('history' in c && c.history)
        for (const [name, sql] of Object.entries(c.history))
          put(path.join(dir, 'supabase/migrations', name), sql as string);
      put(
        path.join(dir, 'scripts/ci/supabase-schema-manifest.json'),
        JSON.stringify({
          tables: c.tables,
          functions: 'functions' in c ? c.functions : [],
        })
      );
      put(
        path.join(dir, 'scripts/ci/supabase-columns-manifest.json'),
        JSON.stringify({ columns: c.columns })
      );
      git(dir, ['init', '-q']);
      git(dir, ['add', '.']);
      git(dir, [
        '-c',
        'user.name=Gate Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        'baseline',
      ]);
      const before = git(dir, ['rev-parse', 'HEAD']);
      put(migration, c.now);
      git(dir, ['add', '.']);
      git(dir, [
        '-c',
        'user.name=Gate Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        'commit',
        '-qm',
        'probe',
      ]);
      const result = cli(dir, process.execPath, [gate, before]);
      expect(result.status, result.stdout + '\n' + result.stderr).toBe(c.expected);
      if ('output' in c) {
        expect(result.stdout).toContain(c.output);
        expect(result.stdout).not.toContain(
          'every object these migrations declare exists in the live schema'
        );
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
