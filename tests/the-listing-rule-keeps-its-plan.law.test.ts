/**
 * LAW - The listing rule keeps its plan.
 *
 * Hiding test and deleted accounts broke three leaderboards on 2026-12-30: the
 * rule was a SQL function behind a view behind a SQL function, planned again on
 * every ask at 0.7 ms each, and some boards ask tens of thousands of times.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const DIR = 'supabase/migrations/';
const defines =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+smarter_private\.fn_ca_listed_player\s*\(([\s\S]*?)\bAS\b/i;

it('the newest listing rule is PL/pgSQL, which plans each statement once', () => {
  const newest = readdirSync(DIR)
    .filter((name) => name.endsWith('.sql') && name >= '20261231085938')
    .sort()
    .reverse()
    .map((name) => defines.exec(readFileSync(DIR + name, 'utf8'))?.[1])
    .find(Boolean)!;
  expect(newest).toMatch(/LANGUAGE\s+plpgsql/i);
  expect(newest).toMatch(/STABLE\s+SECURITY\s+DEFINER/i);
});

it('a real server proves the answers and the cost on every migration', () => {
  expect(readFileSync('.github/workflows/migration-pg17-proofs.yml', 'utf8')).toContain(
    'run: python3 -B scripts/ci/test-the-listing-rule-keeps-its-plan-postgres.py'
  );
});
