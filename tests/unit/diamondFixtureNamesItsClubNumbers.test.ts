import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// The column default is a random number with no retry, so four clubs that left it
// out failed an unrelated pull request on 2026-12-18 (issue 13660).
it('the diamond games fixture gives every club its own number', () => {
  const seed = readFileSync(
    join(__dirname, '../fixtures/accounting-delivery/diamond-games/seed.sql'),
    'utf8'
  );
  const inserts = [...seed.matchAll(/INSERT INTO public\.clubs\s*\(([^)]*)\) VALUES([^;]*);/g)];
  expect(inserts).toHaveLength(1);
  const [, columns, rows] = inserts[0];
  expect(columns.split(',')[0].trim()).toBe('club_id');
  const numbers = [...rows.matchAll(/^\s*\((\d{5}),/gm)].map((m) => m[1]);
  expect(numbers).toHaveLength((rows.match(/^\s*\(/gm) ?? []).length);
  expect(new Set(numbers).size).toBe(4);
});
