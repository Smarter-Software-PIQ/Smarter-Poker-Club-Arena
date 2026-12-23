/**
 * LAW - THE REWARD REPORT JUDGES A PAYMENT BY THE TERMS OF ITS OWN DATE (2026-12-23).
 *
 * The Reward Integrity report knew a mission as 4 diamonds and a month as 3,300 or 4,500. The amounts
 * and caps moved into versioned rows, and from 2026-12-24 every correct payment would have been
 * reported as wrong. A report that cries wolf hides the wrong amount it exists to find.
 *
 * THIS LAW FAILS WHEN the newest body of the report, or of a helper it judges with, holds a reward
 * amount or a cap of its own again, or stops reading the terms.
 * scripts/ci/test-reward-report-reads-the-terms-postgres.mjs runs it on PostgreSQL.
 */
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = '20261223131443_the_reward_report_judges_by_the_terms_in_force.sql';
const BODIES = {
  reward_integrity_snapshot_at_v1: [
    'daily_v1_paid_right',
    'diamond_activity_over_cap',
    'daily_v1_terms',
    'diamond_activity_terms_on',
  ],
  daily_v1_paid_right: ['daily_v1_amount', 'daily_v1_terms'],
  diamond_activity_over_cap: ['diamond_activity_terms_on'],
} as const;

function newest(fn: string): string {
  for (const name of migrationNames()
    .filter((n) => n >= NAME)
    .sort()
    .reverse()) {
    const m = [
      ...migrationText(name).matchAll(
        new RegExp(
          `CREATE (?:OR REPLACE )?FUNCTION smarter_private\\.${fn}\\([\\s\\S]*?AS (\\$\\w*\\$)([\\s\\S]*?)\\1`,
          'g'
        )
      ),
    ].pop();
    if (m) return m[2]!.replace(/--[^\n]*/g, ' ');
  }
  throw new Error(`${fn} is not defined`);
}

describe('LAW: the reward report reads the terms in force', () => {
  it.each(Object.entries(BODIES))('%s holds no amount or cap of its own', (fn, reads) => {
    const body = newest(fn);
    for (const read of reads) expect(body, read).toContain(`smarter_private.${read}(`);
    expect(body).not.toMatch(/\b(?:3300|4500|3000|6000|110|150|300|600)\b/);
    // The 100 of the four closed streak cases is a settled receipt, not a term.
    const amounts = body.match(
      /(?:amount|diamonds|paid|numeric)\s*(?:=|<>|IS (?:NOT )?DISTINCT FROM)\s*[1-9]\d*/g
    );
    expect(amounts ?? []).toEqual(fn === 'reward_integrity_snapshot_at_v1' ? ['amount=100'] : []);
  });
});
