/**
 * LAW: TWO MODULES NEVER DIFFER ONLY BY LETTER CASE (2026-12-31).
 *
 * `TournamentStartHere.tsx` and `tournamentStartHere.ts` sat side by side. An import without an
 * extension then names both: esbuild stopped on every system, and on a Mac TypeScript and the
 * development server took the wrong file. Production's own build on Linux did not notice.
 */
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('no two TypeScript modules under src share a path once letter case is ignored', () => {
  const byName = new Map<string, string[]>();
  const files = readdirSync(resolve(__dirname, '../src'), { recursive: true, encoding: 'utf8' });
  for (const file of files) {
    if (!/\.tsx?$/.test(file) || file.endsWith('.d.ts')) continue;
    const key = file.replace(/\.tsx?$/, '').toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), file]);
  }
  expect(byName.size).toBeGreaterThan(1000);
  expect([...byName.values()].filter((same) => same.length > 1)).toEqual([]);
});
