/**
 * LAW - A NEW TABLE HOLDS ITS SLOT FOR THIRTY MINUTES (20261201152918).
 *
 * Production, 24 hours to 2026-12-01: 30 of 129 hourly-cap closures closed a
 * table under 15 minutes old, 28 of them a popular game's new feeder, 25 while
 * another table had just opened. 20261129225316 let an arriving table take the
 * slot of the worst ranked table and drained the worst ranked table whatever
 * its age, so on a full floor feeders ping-ponged between the popular games.
 *
 * Now a table is settled once it has run fn_cash_hourly_table_settle(); an
 * empty table yields only over a worse SETTLED table; the floor drains the
 * worst ranked settled tables first (an unsettled one only when every settled
 * one already drains: the cap stays hard). Behaviour is proved natively by
 * scripts/ci/test-a-new-table-holds-its-slot-for-thirty-minutes-postgres.py.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION = read(
  'supabase/migrations/20261201152918_a_new_table_holds_its_slot_for_thirty_minutes.sql'
);

function between(text: string, start: string, end: string): string {
  const a = text.indexOf(start);
  expect(a, `missing: ${start}`).toBeGreaterThan(-1);
  const b = text.indexOf(end, a + start.length);
  expect(b, `missing end after: ${start}`).toBeGreaterThan(a);
  return text.slice(a, b + end.length);
}

const PLAN = between(MIGRATION, 'CREATE FUNCTION public.fn_cash_hourly_slot_plan()', '$function$;');
const EXCESS = between(
  MIGRATION,
  'CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_excess(',
  '$function$;'
);
const DRAIN = between(
  MIGRATION,
  'CREATE OR REPLACE FUNCTION public.fn_cash_hourly_table_drain_candidate()',
  '$function$;'
);

describe('a new table holds its slot for thirty minutes', () => {
  it('the settle time is thirty minutes, in one function', () => {
    expect(
      between(MIGRATION, 'CREATE FUNCTION public.fn_cash_hourly_table_settle()', '$function$;')
    ).toContain("SELECT interval '30 minutes';");
    expect(PLAN).toContain(
      'coalesce(l.opened_at <= clock_timestamp() - public.fn_cash_hourly_table_settle(), true) AS settled'
    );
  });

  it('an empty table yields only over a worse settled table', () => {
    expect(PLAN).toMatch(
      /WHERE nb\.settled\s+AND ROW\(nb\.deep, -nb\.played, -nb\.last_played, nb\.ordinal\)\s+> ROW\(cd\.deep, -cd\.played, -cd\.last_played, cd\.ordinal\)/
    );
  });

  it('the floor drains the worst settled tables first, exactly as many as it is over', () => {
    expect(PLAN).toContain('row_number() OVER (ORDER BY nb.settled DESC, nb.n DESC) AS k');
    expect(PLAN).toContain('greatest(0, count(*) OVER () - (SELECT rm.budget FROM room rm)) AS over');
    expect(PLAN).toContain('d.k <= d.over');
  });

  it('excess and the drain read the plan, settled first', () => {
    expect(EXCESS).toContain('p.occupied AND p.drains');
    expect(DRAIN).toContain('WHERE p.occupied AND p.drains');
    expect(DRAIN).toContain('ORDER BY p.settled DESC, p.n DESC, p.table_id DESC');
  });

  it("the feeder opener's ranked branch reads settled tables only", () => {
    expect(MIGRATION).toContain('WHERE pl.occupied AND pl.settled');
  });

  it('is private, pins its predecessors and is probed before commit', () => {
    expect(MIGRATION).toContain(
      'REVOKE ALL ON FUNCTION public.fn_cash_hourly_slot_plan() FROM PUBLIC, anon, authenticated;'
    );
    expect(MIGRATION).toContain("RAISE EXCEPTION 'slot_settle_predecessor_changed:%'");
    for (const fn of [
      'fn_cash_hourly_slot_plan',
      'fn_cash_hourly_table_settle',
      'fn_cash_hourly_table_excess',
      'fn_cash_hourly_table_drain_candidate',
      'fn_cash_hourly_feeder_admissible',
    ]) {
      expect(MIGRATION).toContain(`-- @probe-for: public.${fn}\nDO $probe$`);
    }
  });

  it('its native proof runs in CI', () => {
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-a-new-table-holds-its-slot-for-thirty-minutes-postgres.py'
    );
  });
});
