/**
 * LAW (MULTI-DAY-DESIGN.md section 12, multi-flight-v1, 2026-12-17): a flight
 * entry's funding receipt maps to exactly one flight membership; a player holds
 * at most one live membership per event (re-entry only after elimination, a
 * qualified player never buys another flight); each membership yields at most
 * one bag, and each bag at most one entitlement. Horses and humans are the same
 * rows under the same rules.
 *
 * Executed on a real PostgreSQL by scripts/ci/test-multi-flight-stages.py.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIG = join(ROOT, 'supabase', 'migrations');
const migration = (version: string) => {
  const name = readdirSync(MIG).find((file) => file.startsWith(version + '_'));
  if (!name) throw new Error('migration ' + version + ' is missing');
  return readFileSync(join(MIG, name), 'utf8');
};
const code = (source: string) => source.replace(/--[^\n]*/g, ' ');
const VOCABULARY = code(migration('20261217164610'));
const FOUNDATION = code(migration('20260924043217'));

describe('a flight entry is one membership, one bag and one entitlement', () => {
  it('one funding receipt, one membership', () => {
    expect(VOCABULARY).toMatch(/funding_receipt_id uuid NOT NULL UNIQUE/);
  });

  it('one live membership per player per event', () => {
    expect(VOCABULARY).toMatch(
      /CREATE UNIQUE INDEX tournament_flight_memberships_one_live\s+ON public\.tournament_flight_memberships \(tournament_id, user_id\)\s+WHERE state IN \('registered', 'playing', 'qualified'\);/,
    );
  });

  it('a membership moves only forward and is never deleted', () => {
    expect(VOCABULARY).toMatch(/OLD\.state = 'registered' AND NEW\.state IN \('playing', 'refunded'\)/);
    expect(VOCABULARY).toMatch(/OLD\.state = 'playing' AND NEW\.state IN \('eliminated', 'qualified'\)/);
    expect(VOCABULARY).toMatch(/MULTI_FLIGHT_MEMBERSHIP_IS_PERMANENT/);
    expect(VOCABULARY).not.toMatch(/is_horse/);
  });

  it('one membership, at most one bag; one bag, at most one entitlement', () => {
    expect(VOCABULARY).toMatch(/ADD COLUMN membership_id uuid UNIQUE/);
    expect(FOUNDATION).toMatch(/source_bag_row_id\s+uuid NOT NULL UNIQUE/);
    expect(FOUNDATION).toMatch(/UNIQUE \(tournament_id, user_id, target_stage_no\)/);
  });

  it('touches no hot table and adds no foreign key to one', () => {
    expect(VOCABULARY).not.toMatch(/ALTER TABLE public\.(tournaments|tournament_players|tables|table_seats)\b/);
    expect(VOCABULARY).not.toMatch(/REFERENCES public\.(tournaments|tournament_players|tables|table_seats|tournament_participant_funding_receipts)\b/);
  });

  it('the harness executes the rule', () => {
    const harness = readFileSync(join(ROOT, 'scripts/ci/test-multi-flight-stages.py'), 'utf8');
    for (const name of [
      'a_membership_is_written_only_by_the_flight_writer_on_a_flight',
      're_entry_only_after_elimination_and_a_qualifier_never_buys_again',
      'a_membership_yields_at_most_one_bag',
    ]) {
      expect(harness).toContain(name);
    }
  });
});
