import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A schema-only rehearsal carries the rows its guards read.
 *
 * 2026-12-18: the registration door (20261217173915) replaces two buy-in layers
 * the heads-up rematch copies, so it ends with
 * smarter_private.heads_up_rematch_rederive(), which refuses unless
 * public.ca_heads_up_rematch_sources holds its eight pins. Production holds
 * them; the rehearsal copy is schema-only and held none, so "Window migrations
 * install against production's schema" refused a migration production installs.
 *
 * Registry: docs/laws.d/tests-a-schema-only-rehearsal-carries-the-rows-its-guards-read.md
 */
const root = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const workflow = read('.github/workflows/window-migrations-install-before-merge.yml');
const restore = read('scripts/ci/restore-schema-for-rehearsal.sh');
const helper = read('scripts/ci/rehearsal_reference_rows.py');
const listed = JSON.parse(read('scripts/ci/rehearsal-reference-rows.json')).tables as Record<
  string,
  { max_rows: number; reason: string }
>;
const migrationDir = resolve(root, 'supabase/migrations');
const migrations = readdirSync(migrationDir)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort()
  .map((f) => readFileSync(resolve(migrationDir, f), 'utf8'));
const all = migrations.join('\n');

// Column names that could hold a person, money or a session. A listed table
// carries code-pinning metadata only, because its rows are published in a
// public workflow artifact.
const PERSONAL = /(user|player|member|email|phone|ip_?addr|address|name_|balance|amount|chips|token|secret|session|password|wallet)/i;

function createTable(table: string): string {
  const [schema, rel] = table.split('.');
  const re = new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?${schema}\\.${rel} \\(([\\s\\S]*?)\\n\\);`);
  const m = all.match(re);
  expect(m, `${table} is created by a migration`).not.toBeNull();
  return m![1];
}

describe('a schema-only rehearsal carries the rows its guards read', () => {
  it('lists the heads-up rematch pins, which every re-deriving migration reads', () => {
    expect(listed['public.ca_heads_up_rematch_sources']).toBeDefined();
    if (/PERFORM smarter_private\.heads_up_rematch_rederive\(\)/.test(all)) {
      expect(Object.keys(listed)).toContain('public.ca_heads_up_rematch_sources');
    }
  });

  it('lists only small code-pinning tables, each with its reason', () => {
    for (const [table, entry] of Object.entries(listed)) {
      expect(table).toMatch(/^(public|smarter_private)\.[a-z0-9_]+$/);
      expect(entry.reason.length, table).toBeGreaterThanOrEqual(40);
      expect(entry.max_rows, table).toBeGreaterThan(0);
      expect(entry.max_rows, table).toBeLessThanOrEqual(100);
      const columns = createTable(table)
        .split('\n')
        .map((line) => line.trim().match(/^([a-z_][a-z0-9_]*)\s/)?.[1])
        .filter((c): c is string => Boolean(c) && !/^(constraint|primary|unique|check|foreign)$/i.test(c!));
      expect(columns.length, table).toBeGreaterThan(0);
      for (const column of columns) expect(column, `${table}.${column}`).not.toMatch(PERSONAL);
    }
  });

  it('captures the rows read-only, bounded, beside the schema, and loads them into the copy', () => {
    expect(workflow).toContain('scripts/ci/rehearsal-reference-rows.json');
    expect(workflow).toContain('scripts/ci/rehearsal_reference_rows.py');
    expect(workflow).toMatch(/rehearsal_reference_rows\.py capture "\$RUNNER_TEMP\/out\/reference-rows\.json"/);
    expect(workflow).toContain('${{ runner.temp }}/out/reference-rows.json');
    expect(workflow).toMatch(
      /restore-schema-for-rehearsal\.sh "\$RUNNER_TEMP\/in\/schema\.dump" window-rehearsal-db "\$RUNNER_TEMP\/in\/reference-rows\.json"/,
    );
    expect(helper).toContain('default_transaction_read_only=on');
    expect(helper).toMatch(/holds %d rows \(expected 1\.\.%d\)/);
    expect(restore).toMatch(/REFERENCE_ROWS="\$\{3:-\}"/);
    expect(restore).toMatch(/rehearsal_reference_rows\.py" load "\$REFERENCE_ROWS" "\$NAME"/);
    // Loaded after production's owners are set and before the copy is used.
    expect(restore.indexOf('rehearsal_reference_rows.py" load')).toBeGreaterThan(restore.indexOf('owners.sql'));
    expect(restore.indexOf('rehearsal_reference_rows.py" load')).toBeLessThan(restore.indexOf('DELETE FROM cron.job'));
  });
});
