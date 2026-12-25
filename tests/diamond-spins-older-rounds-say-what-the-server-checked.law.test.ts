/**
 * LAW - an older Mines or Donkey Cross round says what the SERVER checked.
 *
 * Owner ruling 2026-12-22: the odds are "internal use only". The page used to hold
 * every ladder sum and crossing chance so that it could say "verified" itself. The
 * server draws and prices the round again and says so, and the page keeps no sums.
 *
 * What the functions answer is proven by tests/sql/diamond-spins-older-rounds-checked.sql
 * in the accounting harness. This keeps a later migration from quietly going round it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase', 'migrations');
const FILE = '20261224210457_diamond_spins_older_rounds_say_what_the_server_checked.sql';
const read = (f: string) => readFileSync(join(DIR, f), 'utf8').replace(/--[^\n]*/g, '');
const later = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f > FILE)
  .map((f) => [f, read(f)] as const);

const RESULT = /FUNCTION\s+(?:public\.)?fn_choice_result\s*\([\s\S]*?\$(\w*)\$([\s\S]*?)\$\1\$/gi;
const CLOSED =
  /GRANT\s+[^;]*\bfn_choice_(?:round_checked|road_end)\b[^;]*\bTO\b[^;]*\b(?:anon|authenticated|PUBLIC)\b/i;
const PRICED = /'[a-z_]*(?:chance|probab|odds|weight|return|rtp|edge)[a-z_]*'\s*,/i;

function wrong(sql: string): string[] {
  const out: string[] = [];
  for (const [, , body] of sql.matchAll(RESULT)) {
    if (!/fn_choice_round_checked\(r\)/.test(body)) out.push('a round answers unchecked');
    if (!/fn_choice_road_end\(r\)/.test(body)) out.push('a road answers without its end');
    if (PRICED.test(body)) out.push('a round answers with a price or a chance');
  }
  if (CLOSED.test(sql)) out.push('a browser role may call the check itself');
  return out;
}

describe('an older round says what the server checked', () => {
  it('the answer carries the check and the road end, and neither function is open', () => {
    const sql = read(FILE);
    expect(sql).toContain("jsonb_build_object('checked',public.fn_choice_round_checked(r))");
    expect(sql).toContain("jsonb_build_object('road_end',public.fn_choice_road_end(r))");
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_choice_round_checked\(diamond_choice_rounds\),public\.fn_choice_road_end\(diamond_choice_rounds\) FROM PUBLIC, anon, authenticated/
    );
    expect(wrong(sql)).toEqual([]);
  });

  it('no later migration takes the check away, opens it, or adds a price', () => {
    expect(later.flatMap(([f, sql]) => wrong(sql).map((w) => `${f}: ${w}`))).toEqual([]);
  });

  it('would see each', () => {
    const answer = (body: string) =>
      `CREATE OR REPLACE FUNCTION public.fn_choice_result(r diamond_choice_rounds) RETURNS jsonb AS $f$ SELECT ${body} $f$;`;
    const good = 'public.fn_choice_round_checked(r), public.fn_choice_road_end(r)';
    expect(wrong(answer(good))).toEqual([]);
    expect(wrong(answer("jsonb_build_object('ok',true)"))).toHaveLength(2);
    expect(wrong(answer(`${good}, 'next_chance', 0.5`))).toHaveLength(1);
    expect(
      wrong(
        'GRANT EXECUTE ON FUNCTION public.fn_choice_round_checked(diamond_choice_rounds) TO authenticated;'
      )
    ).toHaveLength(1);
  });

  it('the accounting harness installs it and runs the proof', () => {
    const harness = readFileSync(join(ROOT, 'scripts/dev/test-accounting-delivery.sh'), 'utf8');
    expect(harness).toContain(`supabase/migrations/${FILE}`);
    expect(harness.indexOf('tests/sql/diamond-spins-older-rounds-checked.sql')).toBeGreaterThan(
      harness.indexOf(FILE)
    );
  });
});
