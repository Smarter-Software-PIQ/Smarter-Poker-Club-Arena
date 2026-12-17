/**
 * LAW: A SEAT IS READ BY THE POLICY THAT ALREADY COVERS ITS OVERSEER
 *
 * Migration 20261217193516. On 2026-12-17 the lobby's players count
 * (get_club_players_playing and get_club_home) took 330 ms for KingFish, a
 * union overseer, and 81 ms for a player who oversees nothing. The difference
 * was row security on table_seats: union_overseer_read ran an EXISTS over
 * tables with fn_is_union_overseer once per live seat (0.41 ms x 406 seats).
 * That policy granted nothing seat_read_with_table_or_own does not already
 * grant (both EXISTS read the same table under the same reader, and the
 * overseer one only adds a condition), so the migration drops it.
 *
 * What this pins:
 *  - the drop installs only in the daily break, takes table_seats before any
 *    policy statement, proves the covering rule is in place before it drops,
 *    and asserts the end state after;
 *  - no later migration puts a per-seat overseer probe back on table_seats;
 *  - no later migration narrows seat_read_with_table_or_own's plain
 *    readable-table branch, which is what makes the drop lose nothing.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = resolve(__dirname, '..', 'supabase', 'migrations');
const VERSION = '20261217193516';
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const NAME = files.find((f) => f.startsWith(`${VERSION}_`));
if (!NAME) throw new Error(`migration ${VERSION} is missing`);
const MIG = readFileSync(resolve(DIR, NAME), 'utf8');
const code = (s: string) => s.replace(/--[^\n]*/g, ' ');
const CODE = code(MIG);
const later = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((file) => ({ file, sql: code(readFileSync(resolve(DIR, file), 'utf8')) }));

const SEAT_POLICY =
  /(?:CREATE|ALTER)\s+POLICY\s+("[^"]+"|[A-Za-z_][A-Za-z0-9_]*)\s+ON\s+(?:public\.)?table_seats\b[\s\S]*?;/gi;
const OVERSEER_PROBE = /\b(fn_is_union_overseer|fn_union_oversees_club|fn_is_any_union_overseer)\s*\(/i;
const PLAIN_TABLE_BRANCH =
  /EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+(?:public\.)?tables\s+t\s+WHERE\s+\(?\s*t\.id\s*=\s*table_seats\.table_id\s*\)?\s*\)/i;

describe('LAW: a seat is read by the policy that already covers its overseer', () => {
  it('installs in the daily break and names the seat table it locks', () => {
    expect(MIG).toMatch(/^-- @install-window: daily-maintenance$/m);
    expect(MIG).toMatch(/^-- @locks: public\.table_seats$/m);
    expect(MIG).toMatch(/^-- @live-proof: NOT EXISTS \(SELECT 1 FROM pg_policies .*'union_overseer_read'\)$/m);
    expect(CODE.match(/^\s*BEGIN;/gm)?.length).toBe(1);
    expect(CODE.match(/^\s*COMMIT;/gm)?.length).toBe(1);
    expect(CODE).toContain("SET LOCAL statement_timeout = '5s';");
    expect(CODE).toContain("SET LOCAL lock_timeout = '1s';");
  });

  it('proves the covering rule first, locks the seat table, then drops only the overseer policy', () => {
    const pre = CODE.indexOf("seat_read_with_table_or_own lost its plain readable-table branch");
    const lock = CODE.indexOf('LOCK TABLE public.table_seats IN ACCESS EXCLUSIVE MODE;');
    const drop = CODE.indexOf('DROP POLICY IF EXISTS union_overseer_read ON public.table_seats;');
    const firstPolicy = CODE.search(/\b(CREATE|ALTER|DROP)\s+POLICY\b/);
    expect(pre).toBeGreaterThan(-1);
    expect(lock).toBeGreaterThan(pre);
    expect(drop).toBeGreaterThan(lock);
    expect(firstPolicy).toBe(drop);
    expect(CODE.match(/\b(CREATE|ALTER|DROP)\s+POLICY\b/gi)).toHaveLength(1);
    expect(CODE).not.toMatch(/\b(INSERT\s+INTO|UPDATE\s+public\.|DELETE\s+FROM|TRUNCATE|GRANT|REVOKE)\b/i);
  });

  it('asserts the end state it leaves', () => {
    for (const needle of [
      'union_overseer_read is still on table_seats',
      'seat_read_with_table_or_own went missing',
      'seat_identity_stays_anonymous went missing',
      '"Service role manages" went missing',
      'a browser role reads every seat',
      'anon reads table_seats',
    ]) {
      expect(CODE, needle).toContain(needle);
    }
  });

  it('no later migration puts a per-seat overseer probe back on table_seats', () => {
    const offenders = later.flatMap(({ file, sql }) =>
      [...sql.matchAll(SEAT_POLICY)]
        .filter((m) => OVERSEER_PROBE.test(m[0]))
        .map((m) => `${file}: ${m[1]}`)
    );
    expect(
      offenders,
      'seat_read_with_table_or_own already covers every seat an overseer can see; a per-seat overseer probe only costs time'
    ).toEqual([]);
  });

  it("no later migration narrows seat_read_with_table_or_own's plain readable-table branch", () => {
    const offenders = later.flatMap(({ file, sql }) =>
      [...sql.matchAll(SEAT_POLICY)]
        .filter((m) => /seat_read_with_table_or_own/.test(m[1]) && !PLAIN_TABLE_BRANCH.test(m[0]))
        .map(() => file)
    );
    expect(offenders).toEqual([]);
  });

  it('the guards recognise what they refuse', () => {
    const probe =
      'CREATE POLICY union_overseer_read ON public.table_seats FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.tables t WHERE t.id = table_seats.table_id AND fn_is_union_overseer(t.union_id, auth.uid())));';
    const m = [...probe.matchAll(SEAT_POLICY)];
    expect(m).toHaveLength(1);
    expect(OVERSEER_PROBE.test(m[0][0])).toBe(true);
    expect(
      PLAIN_TABLE_BRANCH.test(
        'USING (user_id = (SELECT auth.uid()) OR EXISTS (SELECT 1 FROM public.tables t WHERE t.id = table_seats.table_id))'
      )
    ).toBe(true);
    expect(
      PLAIN_TABLE_BRANCH.test(
        'USING (EXISTS (SELECT 1 FROM public.tables t WHERE t.id = table_seats.table_id AND t.is_private))'
      )
    ).toBe(false);
  });
});
