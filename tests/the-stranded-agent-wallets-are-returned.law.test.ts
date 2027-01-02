import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/**
 * LAW: the block rehearsed for 20270102113002 is the block that moves 65 people's chips (2027-01-02).
 *
 * It can only run for real once. Its rehearsal runs a copy with production's own functions; a copy
 * that drifts proves nothing.
 */
const NAME = '20270102113002_sixty_five_former_agents_hold_their_own_chips_again';
const migration = readFileSync(`supabase/migrations/${NAME}.sql`, 'utf8');
const rehearsal = readFileSync(`scripts/dev/rehearsals/${NAME}.verify.sql`, 'utf8');
const block = migration.slice(
  migration.indexOf('DO $settle$'),
  migration.lastIndexOf('$settle$;') + '$settle$;'.length
);

it('rehearses the exact block the migration installs', () => {
  expect(block.length).toBeGreaterThan(5_000);
  expect(rehearsal).toContain(`c_block constant text := $mig$${block}$mig$;`);
});

it('names every person and amount in the header, and they add up', () => {
  const cases = JSON.parse(block.match(/c_cases constant jsonb := '([^']*)'::jsonb/)![1]) as [
    string,
    string,
    number,
  ][];
  const header = migration.slice(0, migration.indexOf('BEGIN;'));
  expect(cases).toHaveLength(65);
  expect(cases.reduce((sum, [, , amount]) => sum + Math.round(amount * 100), 0)).toBe(4_617_932);
  for (const [, , amount] of cases) expect(header).toContain(amount.toFixed(2));
});
