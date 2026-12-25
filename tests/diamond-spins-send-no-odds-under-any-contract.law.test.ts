/**
 * LAW - no Diamond Spins answer carries the wheel's odds, under any contract.
 *
 * Owner ruling 2026-12-22: "you don't need to show the odds of the game. thats
 * internal use only." Contract 7 sent none, but only while it was live and only for
 * its own spins: the receipts of contracts 1 to 6 still answered with their weights,
 * the way back to contract 6 would have sent them with every state, and a player
 * could read four of them straight from wheel_batch_requests.
 *
 * What the functions really answer, under contract 7 and after the written rollback,
 * is proven by tests/sql/diamond-spins-send-no-odds.sql in the accounting harness.
 * This keeps a later migration from quietly going round it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const FILE = '20261224113124_diamond_spins_send_no_odds_under_any_contract.sql';
const read = (f: string) => readFileSync(join(DIR, f), 'utf8').replace(/--[^\n]*/g, '');
const later = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f > FILE)
  .map((f) => [f, read(f)] as const);

/** The one function a receipt leaves by, as a migration writes it. */
const RESULT =
  /FUNCTION\s+(?:public\.)?fn_wheel_spin_result\s*\([\s\S]*?\$(\w*)\$([\s\S]*?)\$\1\$/gi;
/** What only the server may read: the whole record, the check, the averages, the stored batches. */
const CLOSED =
  /GRANT\s+[^;]*\b(?:fn_wheel_spin_record|fn_wheel_draw_checked|fn_diamond_game_lifetime|wheel_batch_requests)\b[^;]*\bTO\b[^;]*\b(?:anon|authenticated|PUBLIC)\b/i;

function opens(sql: string): string[] {
  const wrong: string[] = [];
  for (const [, , body] of sql.matchAll(RESULT))
    if (!/fn_diamond_strip_odds/.test(body)) wrong.push('fn_wheel_spin_result answers unstripped');
  if (CLOSED.test(sql)) wrong.push('a browser role is granted what holds the odds');
  return wrong;
}

describe('no Diamond Spins answer carries odds', () => {
  it('the receipt is stripped, checked on the server, and kept whole for the server', () => {
    const sql = read(FILE);
    expect([...sql.matchAll(RESULT)].some(([, , b]) => /fn_diamond_strip_odds\(r\)/.test(b))).toBe(
      true
    );
    expect(sql).toMatch(/fn_wheel_draw_checked\(r->'fairness'/);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_wheel_spin_record\(wheel_spins\) FROM PUBLIC, anon, authenticated/
    );
    expect(sql).toMatch(/REVOKE SELECT ON public\.wheel_batch_requests FROM anon, authenticated/);
  });

  it('asks the live site first, and refuses before it changes a function players use', () => {
    const sql = read(FILE);
    const asks = sql.indexOf('diamond-spins-client.json');
    expect(asks).toBeGreaterThan(-1);
    expect(sql.indexOf("RAISE EXCEPTION 'client first:")).toBeLessThan(
      sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_wheel_spin_result(')
    );
  });

  it('no later migration sends a receipt with its odds, or opens what holds them', () => {
    expect(later.flatMap(([f, sql]) => opens(sql).map((w) => `${f}: ${w}`))).toEqual([]);
  });

  it('would see either', () => {
    expect(
      opens(
        'CREATE OR REPLACE FUNCTION public.fn_wheel_spin_result(s wheel_spins) RETURNS jsonb AS $f$ SELECT s.receipt_v2 $f$;'
      )
    ).toHaveLength(1);
    expect(opens('GRANT SELECT ON public.wheel_batch_requests TO authenticated;')).toHaveLength(1);
    expect(
      opens('GRANT EXECUTE ON FUNCTION public.fn_wheel_spin_record(wheel_spins) TO service_role;')
    ).toEqual([]);
  });

  it('the accounting harness runs the proof on the installed migration', () => {
    const harness = readFileSync(
      join(__dirname, '..', 'scripts/dev/test-accounting-delivery.sh'),
      'utf8'
    );
    expect(harness).toContain(`supabase/migrations/${FILE}`);
    expect(harness.indexOf('run_game_probe diamond-spins-send-no-odds ')).toBeGreaterThan(
      harness.indexOf(FILE)
    );
  });

  // 2026-12-25: stripping each receipt cost a long history 334 ms where it had cost 7,
  // and no test counted the work. The proof counts it in calls, not in time.
  it('and the proof that a history reads fast runs on what is installed', () => {
    const harness = readFileSync(
      join(__dirname, '..', 'scripts/dev/test-accounting-delivery.sh'),
      'utf8'
    );
    expect(later.filter(([f]) => /_a_diamond_spins_history_reads_fast_again/.test(f))).toHaveLength(
      1
    );
    const installs = harness.indexOf('*_a_diamond_spins_history_reads_fast_again.sql');
    expect(installs).toBeGreaterThan(harness.indexOf(FILE));
    expect(harness.indexOf('"$diamond/history-reads-fast.sql"')).toBeGreaterThan(installs);
  });
});
