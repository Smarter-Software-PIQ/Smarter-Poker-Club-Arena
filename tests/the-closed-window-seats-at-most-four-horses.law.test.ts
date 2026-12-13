/**
 * LAW: horse-only cash is closed 04:00-05:59 Chicago, and a table there seats
 *      at most four Horses (owner order 2026-12-10; clarification 11:16).
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Migration 20261210172301 makes fn_cash_hourly_table_range answer table_cap 0
 * for Chicago hours 4 and 5 and adds the four-Horse limit to the three doors a
 * Horse seat passes (fn_cash_hourly_table_admit, reached by the
 * zzzzzz_horse_roster_seat_guard trigger on every table_seats INSERT or move;
 * fn_cash_hourly_table_admissions, the fleet's projection; and
 * fn_cash_hourly_call_admissible, the waitlist call). The window is read from
 * fn_cash_hourly_table_range's own hour and cap: there is no second clock.
 *
 * This law pins, against the migration:
 *   (a) at most 4 Horses a table inside the window, at every door;
 *   (b) no limit outside the window beyond today's rules (the limit is NULL
 *       there and every door checks IS NOT NULL first);
 *   (c) a person can start a table at 04:30 and it takes up to 4 Horses: the
 *       limit counts Horses only, and human tables stay admitted under it;
 *   (d) no person's seat is ever refused: the seat door's limit sits after the
 *       non-Horse return, and only a Horse arrival is counted against it.
 * The engine half (table_cap 0 is a designed closed window, no alert fires)
 * is tests/a-designed-cash-closed-window-is-not-an-outage.law.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const MIG = '20261210172301_horse_only_cash_closes_from_four_to_six_and_seats_four_horse.sql';
const SQL = readFileSync(join(ROOT, 'supabase/migrations', MIG), 'utf8');
const ADMIT_BASE = readFileSync(
  join(ROOT, 'supabase/migrations/20261129225316_popular_games_get_the_tables.sql'),
  'utf8'
);
const block = (tag: string) => {
  const start = SQL.indexOf(`DO $${tag}$`);
  const end = SQL.indexOf(`END $${tag}$;`, start);
  expect(start, tag).toBeGreaterThan(0);
  expect(end, tag).toBeGreaterThan(start);
  return SQL.slice(start, end);
};
const arr = (alias: string) => {
  const m = SQL.match(new RegExp(`ARRAY\\[([0-9,\\s]+)\\]\\s+AS\\s+${alias}\\b`));
  expect(m, alias).toBeTruthy();
  return m![1].split(',').map((s) => Number(s.trim()));
};

describe('horse-only cash is closed 04:00-05:59 Chicago', () => {
  it('hours 4 and 5 are 0 in every schedule array, and no other hour is', () => {
    for (const alias of ['lo', 'hi', 'wlo', 'whi']) {
      arr(alias).forEach((v, h) => {
        if (h === 4 || h === 5) expect(v, `${alias}[${h}]`).toBe(0);
        else expect(v, `${alias}[${h}]`).toBeGreaterThan(0);
      });
    }
    expect(arr('hi')[6]).toBe(2);
    expect(arr('whi')[6]).toBe(2);
  });

  it('the step-down never ramps into a closed hour: 0 from 04:00:00 sharp', () => {
    expect(SQL.match(/CASE WHEN r\.wd_cur_cap = 0 THEN 0/g)).toHaveLength(2);
    expect(SQL.match(/CASE WHEN r\.cur_cap = 0 THEN 0/g)).toHaveLength(2);
  });

  it('is pinned to the live predecessor and proved live at 04:00, 04:10, 05:50, 06:05 and 03:50', () => {
    expect(SQL).toContain("IS DISTINCT FROM '43390303d75c1058ac81f8bcd3bf49fe'");
    const proof = SQL.split('\n')[0];
    expect(proof.startsWith('-- @live-proof:')).toBe(true);
    for (const [t, cap] of [
      ['04:00', 0],
      ['04:10', 0],
      ['05:50', 0],
      ['06:05', 2],
      ['03:50', 2],
    ] as const)
      expect(proof).toContain(
        `fn_cash_hourly_table_range(timestamp '2026-12-11 ${t}' AT TIME ZONE 'America/Chicago')) = ${cap}`
      );
  });
});

describe('the closed window seats at most four Horses a table', () => {
  it('(a) the limit is 4, read from the range itself (no second clock)', () => {
    expect(SQL).toMatch(
      /SELECT CASE WHEN r\.table_cap = 0 AND r\.local_hour IN \(4, 5\) THEN 4 END\s+FROM public\.fn_cash_hourly_table_range\(p_at\) r;/
    );
    expect(SQL).not.toMatch(
      /fn_cash_closed_window_horse_limit[\s\S]{0,400}America\/Chicago'\)\s*\n\s*RETURNS/
    );
  });

  it('(a) every Horse door refuses a fifth Horse inside the window', () => {
    const admit = block('admit');
    expect(admit).toMatch(
      />= public\.fn_cash_closed_window_horse_limit\(\) THEN\s+RAISE EXCEPTION 'cash_hourly_closed_window_horse_limit/
    );
    const admissions = block('admissions');
    expect(admissions).toContain('AND (wl.lim IS NULL OR hz.n < wl.lim),');
    expect(admissions).toContain(
      'CASE WHEN wl.lim IS NULL THEN 2147483647 ELSE greatest(1, wl.lim - hz.n) END)'
    );
    const call = block('call');
    expect(call).toMatch(/>= public\.fn_cash_closed_window_horse_limit\(\) THEN false/);
    // The refusal is classified as an hourly cap refusal by the engine.
    const refusal = readFileSync(join(ROOT, 'server/src/services/HorseBuyInRefusal.ts'), 'utf8');
    expect(refusal).toContain("m.includes('cash_hourly_')");
  });

  it('(b) outside the window there is no limit beyond the existing rules', () => {
    expect(block('admit')).toContain('IF public.fn_cash_closed_window_horse_limit() IS NOT NULL');
    expect(block('call')).toContain('WHEN public.fn_cash_closed_window_horse_limit() IS NOT NULL');
    expect(block('admissions')).toContain('wl.lim IS NULL OR');
  });

  it('(c) only Horses are counted, so a table a person starts at 04:30 takes up to 4 Horses', () => {
    for (const tag of ['admit', 'call', 'admissions']) {
      const b = block(tag);
      expect(b, tag).toMatch(/JOIN public\.profiles hhp ON hhp\.id=hs\.user_id/);
      expect(b, tag).toMatch(/hhp\.is_horse/);
    }
    // The arriving Horse is never counted against itself.
    expect(block('admit')).toContain('AND hs.user_id<>p_user_id');
  });

  it('(d) no person is ever refused: the seat door limit sits after the non-Horse return', () => {
    const humanReturn = ADMIT_BASE.indexOf(
      ' IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_user_id AND is_horse) THEN'
    );
    const anchor = ADMIT_BASE.indexOf(
      ' -- Origin follows actual first seating across cold starts/older rollbacks;'
    );
    expect(humanReturn).toBeGreaterThan(0);
    expect(anchor).toBeGreaterThan(humanReturn);
    expect(block('admit')).toContain(
      'anchor constant text := $a$ -- Origin follows actual first seating across cold starts/older rollbacks;$a$;'
    );
    // ...and the live proof checks the same order on the installed body.
    expect(SQL.split('\n')[0]).toContain("position('VALUES(p_table_id,true)'");
    // The call door's non-Horse answer stays first.
    const call = block('call');
    expect(call.indexOf('THEN true\n  -- THE CLOSED WINDOW')).toBeGreaterThan(0);
  });
});
