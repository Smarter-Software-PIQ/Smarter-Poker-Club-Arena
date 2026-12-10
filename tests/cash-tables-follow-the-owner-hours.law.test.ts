/**
 * LAW - CASH TABLES FOLLOW THE OWNER'S HOURS, AND HUMAN TABLES NEVER COUNT
 * (owner order, Dan 2026-12-10 10:40 Chicago; migration 20261210164850).
 *
 * Horse-only cash tables run at most:
 *   - 4 from 00:00 to 02:59 and from 22:00 to 23:59 Chicago (unchanged),
 *   - 2 from 03:00 to 13:59,
 *   - 2 to 4 from 14:00 to 17:59,
 *   - 5 to 6 from 18:00 to 21:59,
 * every day of the week. "Any table a human starts only adds to this count,
 * never removes or alters": a table with a human seated, called to a seat, or
 * inside its 30 to 60 minute departure dwell is added on top of the cap and
 * never takes a Horse-only table's slot, whoever started it.
 *
 * This law pins the newest definitions so a later migration cannot quietly
 * raise an hour above the owner's numbers, drop the lowest cap below the 2 the
 * engine floor alarms are tied to (incident 942f1432), or start counting a
 * human table against the cap again.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const FILE = '20261210164850_cash_tables_follow_the_owner_hours_and_human_tables_never_co.sql';

const OWNER_HI = [4, 4, 4, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 4, 4, 4, 4, 6, 6, 6, 6, 4, 4];
const OWNER_LO = [3, 3, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 5, 5, 5, 5, 3, 3];

const migrations = () =>
  readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort();

const array = (src: string, name: string): number[] => {
  const m = src.match(new RegExp(`ARRAY\\[([0-9,]+)\\] AS ${name}\\b`));
  if (!m) throw new Error(`no ${name} array`);
  return m[1].split(',').map(Number);
};

/** The body of `fn` in the newest migration that redefines it. */
const newestBody = (fn: string): { file: string; body: string } => {
  const re = new RegExp(`CREATE OR REPLACE FUNCTION\\s+public\\.${fn}\\(`, 'i');
  const file = migrations()
    .filter((f) => re.test(readFileSync(join(MIGRATIONS, f), 'utf8')))
    .pop();
  if (!file) throw new Error(`no definition of ${fn}`);
  const src = readFileSync(join(MIGRATIONS, file), 'utf8');
  const start = src.search(re);
  const end = src.indexOf('$function$;', start);
  return { file, body: src.slice(start, end) };
};

const code = (body: string) =>
  body
    .split('\n')
    .filter((l) => !/^\s*--/.test(l))
    .join('\n');

describe("cash tables follow the owner's hours (2026-12-10)", () => {
  it('installs exactly the owner schedule, the same on weekends', () => {
    const src = readFileSync(join(MIGRATIONS, FILE), 'utf8');
    expect(array(src, 'hi')).toEqual(OWNER_HI);
    expect(array(src, 'whi')).toEqual(OWNER_HI);
    expect(array(src, 'lo')).toEqual(OWNER_LO);
    expect(array(src, 'wlo')).toEqual(OWNER_LO);
  });

  it('keeps 03:00-13:59 at 2, 14:00-17:59 inside 2 to 4 and 18:00-21:59 inside 5 to 6', () => {
    for (let h = 3; h <= 13; h++) expect(OWNER_HI[h]).toBe(2);
    for (let h = 14; h <= 17; h++) {
      expect(OWNER_LO[h]).toBe(2);
      expect(OWNER_HI[h]).toBe(4);
    }
    for (let h = 18; h <= 21; h++) {
      expect(OWNER_LO[h]).toBe(5);
      expect(OWNER_HI[h]).toBe(6);
    }
  });

  it('no later migration raises an hour above the owner schedule or drops below 2 outside the closed hours', () => {
    const re = /CREATE OR REPLACE FUNCTION\s+public\.fn_cash_hourly_table_range\b/i;
    for (const f of migrations().filter((x) => x >= FILE)) {
      const src = readFileSync(join(MIGRATIONS, f), 'utf8');
      if (!re.test(src)) continue;
      const hi = array(src, 'hi');
      const whi = array(src, 'whi');
      for (let h = 0; h < 24; h++) {
        expect(hi[h], `${f} weekday hour ${h}`).toBeLessThanOrEqual(OWNER_HI[h]);
        expect(whi[h], `${f} weekend hour ${h}`).toBeLessThanOrEqual(OWNER_HI[h]);
      }
      // The daily closed window (owner order 2026-12-10, 20261210172301): hours
      // 4 and 5 may be exactly 0 and nothing else; every other hour keeps 2.
      for (let h = 0; h < 24; h++) {
        if (h === 4 || h === 5) {
          expect(hi[h] === 0 || hi[h] >= 2, `${f} weekday hour ${h}`).toBe(true);
          expect(whi[h] === 0 || whi[h] >= 2, `${f} weekend hour ${h}`).toBe(true);
        } else {
          expect(Math.min(hi[h], whi[h]), `${f} lowest cap hour ${h}`).toBeGreaterThanOrEqual(2);
        }
      }
    }
  });

  it('never counts a table with a human against the cap, in every door that counts', () => {
    for (const fn of [
      'fn_cash_hourly_table_capacity_census',
      'fn_cash_hourly_slot_plan',
      'fn_cash_hourly_table_admissions',
    ]) {
      const { file, body } = newestBody(fn);
      const c = code(body);
      expect(c, `${fn} in ${file}`).toMatch(/WHERE\s+c\.humans\s*=\s*0/);
      expect(c, `${fn} in ${file}`).not.toMatch(
        /human_started\s*,\s*false\)\s*AND\s+c\.humans\s*>\s*0/
      );
    }
  });

  it('the census still treats the 30 to 60 minute departure dwell as a human table', () => {
    expect(code(newestBody('fn_cash_hourly_table_census').body)).toContain(
      'fn_cash_human_departure_dwell'
    );
  });

  it('stays service_role only and is recorded byte-exact', () => {
    const src = readFileSync(join(MIGRATIONS, FILE), 'utf8');
    for (const sig of [
      'fn_cash_hourly_table_range(timestamp with time zone)',
      'fn_cash_hourly_table_capacity_census()',
      'fn_cash_hourly_slot_plan()',
      'fn_cash_hourly_table_admissions()',
    ]) {
      expect(src).toContain(
        `REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon, authenticated;`
      );
      expect(src).toContain(`GRANT EXECUTE ON FUNCTION public.${sig} TO service_role;`);
    }
    const manifest = JSON.parse(
      readFileSync(join(ROOT, 'scripts/ci/recorded-migrations.manifest.json'), 'utf8')
    );
    expect(
      manifest.recordings.some(
        (r: { version: string; md5: string }) =>
          r.version === '20261210164850' && r.md5 === '963f38f29bec4eab1a2c7c381e2fe07e'
      )
    ).toBe(true);
  });
});
