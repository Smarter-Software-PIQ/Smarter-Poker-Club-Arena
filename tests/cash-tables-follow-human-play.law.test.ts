/**
 * LAW - CASH TABLES FOLLOW HUMAN PLAY (Dan 2026-12-03):
 * "SIGNIFICANTLY REDUCE THE AMOUNT OF TABLES RUNNING WHEN HUMANS ARE NOT
 * ONLINE, OR ONLY A HANDFULL ARE LIVE ... NOTHING SHOULD CHANGE FOR
 * TOURNAMENTS, JUST CASH GAMES."
 *
 * fn_cash_hourly_table_range (20261203194215) caps the cash floor from 30 days
 * of measured human play. This law refuses a cap that creeps back up past the
 * human-play schedule without a new measurement, a cap that leaves fewer than
 * two tables above the most human tables ever seen in that hour, a weekend
 * below Dan's 2026-11-29 third-more rule, and a CI chain without the native
 * proof.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const MIGRATION = read('supabase/migrations/20261203194215_cash_tables_follow_human_play.sql');
const array = (name: string): number[] => {
  const m = MIGRATION.match(new RegExp(`ARRAY\\[([0-9,]+)\\] AS ${name}\\b`));
  if (!m) throw new Error(`no ${name} array`);
  return m[1].split(',').map(Number);
};

// Weekday caps, Chicago hours 0..23 (169 table-hours; the old curve ran 477).
const WEEKDAY_HI = [8, 6, 6, 5, 5, 5, 5, 5, 5, 6, 6, 6, 7, 7, 7, 7, 8, 9, 9, 9, 9, 10, 10, 9];
// Most cash tables with a human on them at one moment, per Chicago hour,
// 2026-11-04 .. 2026-12-03 (5-minute buckets, production, read-only).
const HUMAN_MAX = [4, 3, 3, 3, 2, 3, 2, 3, 2, 4, 3, 3, 4, 4, 3, 3, 5, 6, 5, 5, 4, 5, 6, 5];

describe('cash tables follow human play', () => {
  it('runs the measured weekday schedule', () => {
    expect(array('hi')).toEqual(WEEKDAY_HI);
    expect(WEEKDAY_HI.reduce((a, b) => a + b, 0)).toBe(169);
  });

  it('keeps at least two tables above the most humans ever seen in every hour', () => {
    for (let h = 0; h < 24; h++) expect(array('hi')[h]).toBeGreaterThanOrEqual(HUMAN_MAX[h] + 2);
  });

  it('keeps every minimum at or below its cap', () => {
    const lo = array('lo');
    for (let h = 0; h < 24; h++) expect(lo[h]).toBeLessThanOrEqual(array('hi')[h]);
  });

  it('still runs a third more tables on Saturday and Sunday (Dan 2026-11-29)', () => {
    const lo = array('lo');
    const wlo = array('wlo');
    const whi = array('whi');
    for (let h = 0; h < 24; h++) {
      expect(whi[h]).toBeGreaterThanOrEqual(Math.ceil((WEEKDAY_HI[h] * 133) / 100));
      expect(wlo[h]).toBeGreaterThanOrEqual(Math.ceil((lo[h] * 133) / 100));
    }
    expect(MIGRATION).toContain('greatest(s.raw_cap, ceil(s.wd_eff_cap * 1.33)::integer)');
  });

  it('keeps the quarter-hour step-down so no hour evicts tables at a cliff', () => {
    expect(MIGRATION).toContain('round(((r.prev_cap - r.cur_cap)::numeric * r.step) / 4.0)');
  });

  it('pins its predecessor and ends the Lightning-test occupancy bias on Midway only', () => {
    expect(MIGRATION).toContain("IS DISTINCT FROM 'e77d635d47058079541921360ce89eb8'");
    expect(MIGRATION).toMatch(
      /SET occupancy_bias = 1\.0[\s\S]*scope_key = 'fade0000-0000-0000-0000-000000000001'[\s\S]*occupancy_bias = 2\.0;/
    );
  });

  it('never reaches tournaments: the census it caps excludes tournament and Spin tables', () => {
    const census = read(
      'supabase/migrations/20261129220330_a_table_never_breaks_within_thirty_minutes_of_its_last_human.sql'
    );
    expect(census).toContain('t.tournament_id IS NULL');
    expect(census).toContain('NOT coalesce(t.is_spins, false)');
  });

  it('the native Postgres proof runs in CI', () => {
    expect(read('scripts/ci/test-hourly-cash-caps-postgres.py')).toContain(
      'scripts/ci/test-cash-tables-follow-human-play-postgres.py'
    );
  });
});
