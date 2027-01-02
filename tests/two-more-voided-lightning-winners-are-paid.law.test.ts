import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/**
 * LAW: the block rehearsed for 20270102004428 is the block that pays (2027-01-02).
 *
 * The migration pays two real wallets, so it can only be run for real once. Its rehearsal runs a
 * copy of the same block with production's own credit door; a copy that drifts proves nothing.
 */
const NAME = '20270102004428_two_more_voided_lightning_winners_are_paid';
const migration = readFileSync(`supabase/migrations/${NAME}.sql`, 'utf8');
const rehearsal = readFileSync(`scripts/dev/rehearsals/${NAME}.verify.sql`, 'utf8');

it('rehearses the exact block the migration installs', () => {
  const block = migration.slice(
    migration.indexOf('DO $settle$'),
    migration.lastIndexOf('$settle$;') + '$settle$;'.length
  );
  expect(block.length).toBeGreaterThan(5_000);
  expect(rehearsal).toContain(`c_block constant text := $mig$${block}$mig$;`);
});
