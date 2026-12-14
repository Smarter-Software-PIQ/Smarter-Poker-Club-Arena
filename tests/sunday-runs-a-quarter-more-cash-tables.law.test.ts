/**
 * LAW - SUNDAY RUNS A QUARTER MORE CASH TABLES (owner order, Dan 2026-12-13
 * 14:33 Chicago; migration 20261213203759).
 *
 * Dan, verbatim: "sunday should always have 25% more cash tables at all hours
 * then any other day." He gave it after seeing one No Limit Hold'em table at
 * 2 PM on a Sunday: the December cost programme ran Saturday and Sunday on the
 * weekday numbers.
 *
 * On Sunday in America/Chicago the horse-only cash table cap is
 * ceil(weekday cap x 1.25) in every hour. It is computed from the weekday
 * number rather than held in a second array, so a later change to the weekday
 * hours carries Sunday with it and Sunday can never fall back to the weekday
 * number. This replaces the 2026-12-03 "at most 20%" weekend ceiling for
 * Sunday only; Saturday keeps it. The minimum the engine alarms read
 * (target_min) stays the weekday minimum, so no alarm asks for more tables.
 *
 * This law reads the NEWEST definition of fn_cash_hourly_table_range, so a
 * later migration that rewrites the function cannot quietly drop the rule.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const FILE = '20261213203759_sunday_runs_a_quarter_more_cash_tables.sql';
const DEFINES = /CREATE OR REPLACE FUNCTION\s+public\.fn_cash_hourly_table_range\(/i;

const read = (file: string) => readFileSync(join(MIGRATIONS, file), 'utf8');
const body = (src: string) => {
  const start = src.search(DEFINES);
  return src.slice(start, src.indexOf('$function$;', start));
};
const code = (sql: string) =>
  sql
    .split('\n')
    .filter((l) => !/^\s*--/.test(l))
    .join('\n');
const array = (src: string, name: string): number[] => {
  const m = src.match(new RegExp(`ARRAY\\[([0-9,]+)\\] AS ${name}\\b`));
  if (!m) throw new Error(`no ${name} array`);
  return m[1].split(',').map(Number);
};
const definitions = () =>
  readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql') && f >= FILE)
    .sort()
    .filter((f) => DEFINES.test(read(f)));

describe('Sunday runs a quarter more cash tables (2026-12-13)', () => {
  it('every definition from this migration on keeps the Sunday rule', () => {
    const files = definitions();
    expect(files[0]).toBe(FILE);
    for (const f of files) {
      const c = code(body(read(f)));
      // Sunday is read from the Chicago calendar, for this hour and the last.
      expect(c, f).toMatch(/isodow FROM p_at AT TIME ZONE 'America\/Chicago'\)\s*=\s*7\s+AS sun\b/);
      expect(c, f).toMatch(
        /isodow FROM \(p_at - interval '1 hour'\) AT TIME ZONE 'America\/Chicago'\)\s*=\s*7\s+AS psun\b/
      );
      // The Sunday cap is a quarter above the weekday cap, rounded up, and is
      // decided before the Saturday ceiling can clamp it.
      expect(c, f).toMatch(/WHEN c\.sun THEN ceil\(g\.hi\[c\.h \+ 1\] \* 1\.25\)::integer/);
      expect(c, f).toMatch(/WHEN c\.psun THEN ceil\(g\.hi\[c\.ph \+ 1\] \* 1\.25\)::integer/);
      expect(c, f).toMatch(
        /CASE WHEN s\.sun THEN greatest\(s\.raw_cap, ceil\(s\.wd_eff_cap \* 1\.25\)::integer\)\s+WHEN s\.wk THEN least\(/
      );
    }
  });

  it('gives every Sunday hour more tables than the weekday, and at least 25% more', () => {
    for (const f of definitions()) {
      const hi = array(read(f), 'hi');
      expect(hi).toHaveLength(24);
      for (let h = 0; h < 24; h++) {
        const sunday = Math.ceil(hi[h] * 1.25);
        expect(sunday, `${f} hour ${h}`).toBeGreaterThan(hi[h]);
        expect(sunday * 4, `${f} hour ${h}`).toBeGreaterThanOrEqual(hi[h] * 5);
      }
    }
  });

  it('installs 5 / 3 / 5 / 8 / 5 on the 2026-12-10 owner hours', () => {
    const sunday = array(read(FILE), 'hi').map((x) => Math.ceil(x * 1.25));
    expect(sunday).toEqual([
      5, 5, 5, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 5, 5, 5, 5, 8, 8, 8, 8, 5, 5,
    ]);
    expect(sunday.reduce((a, b) => a + b, 0)).toBe(110);
  });

  it('leaves Monday to Saturday and the alarm minimum exactly as they were', () => {
    const before = read(
      '20261210164850_cash_tables_follow_the_owner_hours_and_human_tables_never_co.sql'
    );
    const after = read(FILE);
    for (const name of ['lo', 'hi', 'wlo', 'whi']) {
      expect(array(after, name), name).toEqual(array(before, name));
    }
    const c = code(body(after));
    // Saturday keeps the 20% ceiling; the minimum has no Sunday branch.
    expect(c).toContain('WHEN s.wk THEN least(s.raw_cap, floor(s.wd_eff_cap * 1.2)::integer)');
    expect(c).toContain(
      'CASE WHEN s.wk THEN least(s.raw_min, floor(s.wd_eff_min * 1.2)::integer) ELSE s.raw_min END AS eff_min'
    );
    expect(c).not.toMatch(/sun THEN[^\n]*min/);
  });

  it('pins the body production held, declares what it leaves, and stays service_role only', () => {
    const src = read(FILE);
    expect(src).toContain("IS DISTINCT FROM '43390303d75c1058ac81f8bcd3bf49fe'");
    expect(src).toContain("IS DISTINCT FROM '3a825f857e8babc62564b6ae2dd322de'");
    const sig = 'public.fn_cash_hourly_table_range(timestamp with time zone)';
    expect(src).toContain(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC, anon, authenticated;`);
    expect(src).toContain(`GRANT EXECUTE ON FUNCTION ${sig} TO service_role;`);
    expect(
      readFileSync(join(ROOT, 'scripts/ci/test-hourly-cash-caps-postgres.py'), 'utf8')
    ).toContain('scripts/ci/test-sunday-runs-a-quarter-more-postgres.py');
  });
});
