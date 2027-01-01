/**
 * A RETIRED CLUB'S JACKPOT SWITCH DOES NOT JUDGE ITS PAST HANDS (2026-12-28).
 *
 * Retiring a club switches its jackpot fee off. fn_rake_law_violations reads
 * the switch as it is now, so a hand that paid the fee correctly two minutes
 * before its test club retired was filed as money taken against the club's
 * wishes. Whatever migration last writes the function keeps the exclusion, and
 * keeps judging every club still in play.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const dir = resolve(__dirname, '../supabase/migrations');
const since = readdirSync(dir)
  .filter((f) => f.endsWith('.sql') && f >= '20261228145655')
  .sort()
  .map((f) => readFileSync(resolve(dir, f), 'utf8'))
  .filter((sql) =>
    /CREATE OR REPLACE FUNCTION public\.fn_rake_law_violations|pg_get_functiondef\('public\.fn_rake_law_violations\(interval\)'/.test(
      sql
    )
  );

describe("a retired club's jackpot switch", () => {
  it('never files a hand dealt before the club retired', () => {
    expect(since.length).toBeGreaterThan(0);
    const full = since.filter((s) => /FUNCTION public\.fn_rake_law_violations/.test(s));
    for (const sql of [since[0], ...full]) {
      expect(sql).toMatch(
        /FROM h WHERE bbj_rake_enabled IS FALSE AND bbj > 0\.005\s+AND NOT EXISTS \(SELECT 1 FROM public\.clubs rc WHERE rc\.id = h\.club_id AND rc\.lifecycle_status = '{1,2}retired'{1,2}\)/
      );
    }
  });
});
