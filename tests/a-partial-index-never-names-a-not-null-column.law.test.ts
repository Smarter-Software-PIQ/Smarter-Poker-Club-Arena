/**
 * A PARTIAL INDEX NEVER NAMES A NOT NULL COLUMN IN ITS PREDICATE (2026-12-17).
 *
 * Registry: docs/laws.d/a-partial-index-never-names-a-not-null-column.md
 *
 * PostgreSQL 17 removes `col IS NOT NULL` from a query when col is declared
 * NOT NULL, BEFORE it tries to prove a partial index's predicate. An index
 * whose predicate says `user_id IS NOT NULL` on such a column can then only be
 * proven by a query that happens to compare user_id with a strict operator;
 * idx_tournament_payouts_paid_money (paid_at WHERE amount > 0 AND user_id IS
 * NOT NULL) was matched by nothing, so fn_ca_payout_rows_without_money read
 * tournament_payouts sequentially every hour inside the conservation sweep
 * (4.3 s, 51k blocks on the 2XL disk). Fixed by 20261217184639.
 *
 * The rule: every partial index created by a migration after that one whose
 * predicate contains `<column> IS NOT NULL` declares, on a comment line of the
 * same file, `-- @nullable: <table>.<column>`: the author has looked at the
 * column and it can actually be NULL. A NOT NULL column's IS NOT NULL is
 * simply left out of the predicate (it adds no rows and removes none).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { classifyMigration, loadManifest } from '../scripts/ci/recording-only.mjs';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
export const ENFORCE_AFTER = '20261217184639';
const FILES = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql') && f.slice(0, 14) > ENFORCE_AFTER)
  .sort();

const stripComments = (sql: string): string =>
  sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((l) => l.replace(/--.*$/, ''))
    .join('\n');

export function undeclaredNotNullPredicates(sql: string): string[] {
  const declared = new Set(
    [...sql.matchAll(/^\s*--\s*@nullable:\s*([a-z_][a-z0-9_.]*)\s*$/gim)].map((m) =>
      m[1].toLowerCase()
    )
  );
  const out: string[] = [];
  const re =
    /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\s+ON\s+(?:ONLY\s+)?(?:(?:public|smarter_private)\.)?([a-z_][a-z0-9_]*)[^;]*?\bWHERE\b([^;]*);/gi;
  for (const m of stripComments(sql).matchAll(re)) {
    const [, idx, table, pred] = m;
    for (const c of pred.matchAll(/\b([a-z_][a-z0-9_]*)\s+IS\s+NOT\s+NULL\b/gi)) {
      const col = c[1].toLowerCase();
      if (!declared.has(`${table.toLowerCase()}.${col}`)) out.push(`${idx}: ${table}.${col}`);
    }
  }
  return out;
}

describe('a partial index never names a NOT NULL column in its predicate', () => {
  it('detects an undeclared IS NOT NULL and accepts a declared one', () => {
    const bad =
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS x ON public.tournament_payouts (paid_at) WHERE amount > 0 AND user_id IS NOT NULL;';
    expect(undeclaredNotNullPredicates(bad)).toEqual(['x: tournament_payouts.user_id']);
    expect(undeclaredNotNullPredicates(`-- @nullable: tournament_payouts.user_id\n${bad}`)).toEqual(
      []
    );
    expect(
      undeclaredNotNullPredicates(
        'CREATE INDEX y ON public.tournament_payouts (paid_at) WHERE amount > 0;'
      )
    ).toEqual([]);
  });

  it('every later migration declares each IS NOT NULL column its partial indexes name', () => {
    const manifest = loadManifest(ROOT);
    for (const f of FILES) {
      if (
        classifyMigration(`supabase/migrations/${f}`, { repo: ROOT, manifest }).state === 'recorded'
      )
        continue;
      expect(undeclaredNotNullPredicates(readFileSync(join(MIGRATIONS, f), 'utf8')), f).toEqual([]);
    }
  });
});
