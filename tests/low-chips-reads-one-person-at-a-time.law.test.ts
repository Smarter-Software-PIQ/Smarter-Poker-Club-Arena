/**
 * LAW: THE LOW-CHIPS LIST READS ONE PERSON AT A TIME (2026-12-31, alert 466237).
 *
 * fn_low_chips_candidates answers for a few hundred people inside an 8 second
 * limit. It passed that limit three times in three days because it joined whole
 * history tables to find each person's last play, seat, tournament and deposit,
 * so its cost grew with the platform. Each of those tables is read here only
 * through a lookup tied to one person.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const HEAD = 'CREATE OR REPLACE FUNCTION public.fn_low_chips_candidates(';

function definitions(): string[] {
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(join(DIR, f), 'utf8'))
    .filter((sql) => sql.includes(HEAD))
    .map((sql) => sql.slice(sql.indexOf(HEAD)).split('$function$')[1]);
}

/** Every read of a history table that is not a lookup by one person's id. */
function wholeTableReads(body: string): string[] {
  const reads = [
    ...body.matchAll(
      /\b(FROM|JOIN)\s+public\.(chip_ledger|table_seats|tournament_players|chip_transactions)\s+(\w+)([\s\S]{0,120})/g
    ),
  ];
  expect(reads.length).toBeGreaterThanOrEqual(6);
  return reads
    .filter(
      ([, how, , alias, rest]) =>
        how === 'JOIN' ||
        !new RegExp(
          `^\\s+WHERE\\s+${alias}\\.(?:from_entity_id|to_user_id|user_id)\\s*=\\s*\\w+\\.user_id\\b`
        ).test(rest)
    )
    .map(([, how, table]) => `${how} ${table}`);
}

describe('the low-chips list reads one person at a time', () => {
  const all = definitions();

  it('the newest definition never joins or scans a whole history table', () => {
    expect(wholeTableReads(all[all.length - 1])).toEqual([]);
  });

  it('would have refused the definition that failed on December 31', () => {
    const failed = all.filter((body) => body.includes('max(c.created_at) AS last_play')).pop();
    expect(failed).toBeDefined();
    expect(wholeTableReads(failed!)).toEqual([
      'FROM chip_ledger',
      'FROM table_seats',
      'FROM tournament_players',
      'FROM chip_transactions',
    ]);
  });
});
