/**
 * LAW: A RETIRED DOOR SENDS PEOPLE TO ONE THAT IS THERE (2027-01-01).
 *
 * orb1_buyin_transaction refuses every call and names where to go. It named fn_atomic_buyin, which
 * nothing called and which is dropped. Both functions it names now must be in production's own list.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { newestFunction } from './helpers/promoRulesToday';

it('the refusal names two functions in use, and not the dropped one', () => {
  const body = newestFunction('public.orb1_buyin_transaction');
  expect(body).toMatch(
    /RAISE EXCEPTION '[^']*atomic_table_buyin[^']*fn_micro_task_convert_diamonds/
  );
  expect(body).not.toMatch(/fn_atomic_buyin/);
  const live: string[] = JSON.parse(
    readFileSync(join(__dirname, '../scripts/ci/supabase-schema-manifest.json'), 'utf8')
  ).functions;
  expect(live).toEqual(
    expect.arrayContaining(['atomic_table_buyin', 'fn_micro_task_convert_diamonds'])
  );
});
