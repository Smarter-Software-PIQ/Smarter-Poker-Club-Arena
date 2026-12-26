import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * LAW: A NEW MONEY TRIPWIRE RULE IS REPLAYED BEFORE IT INSTALLS (2026-12-24).
 *
 * On 2026-12-23 the tripwire froze every chip for 43 minutes over a 2,355,159.70 chip Horse top-up.
 * Nobody had asked what the rule would say about money that really moves here. Since 20261224171347
 * the gate asks: it dry-runs the rule being installed now and at each moment of the last 30 days the
 * alarm really tripped, and raises, which rolls the whole migration back, when it would have frozen.
 *
 * The 30-day ranking is never run inside a migration: from a cold disk it took over 13 seconds against
 * a 10-second statement (2026-12-25), and a migration that cannot install holds up every later one.
 *
 * Proven on PostgreSQL 17 by tests/sql/money-tripwire-2026-12-11/run.sh (cases-replay.sql).
 */
const GATE_VERSION = '20261224171347';
const REPLACES = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_ca_money_tripwire\s*\(/i;
const strip = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');

/** What is wrong with a migration that replaces the tripwire, or null. */
function refusal(sql: string): string | null {
  const code = strip(sql);
  const replaced = code.search(REPLACES);
  if (replaced < 0) return null;
  const gate = code.lastIndexOf('fn_ca_money_tripwire_replay_gate(');
  if (gate < replaced)
    return 'never calls fn_ca_money_tripwire_replay_gate after replacing the tripwire';
  if (code.indexOf('COMMIT;', gate) < 0) return 'calls the gate after its COMMIT';
  return null;
}

/** This migration and every later one: no earlier file can use a gate that did not exist. */
const files = readdirSync('supabase/migrations')
  .filter((name) => name.endsWith('.sql') && name >= GATE_VERSION)
  .sort()
  .map((name) => ({ name, sql: readFileSync(`supabase/migrations/${name}`, 'utf8') }));

describe('the money tripwire replays its history before it changes', () => {
  it('every later migration that replaces the tripwire passes through the gate before COMMIT', () => {
    const later = files.filter((f) => REPLACES.test(strip(f.sql)));
    expect(later.map((f) => [f.name, refusal(f.sql)]).filter(([, why]) => why)).toEqual([]);
  });

  it('its install probe reads an empty hour: the gate and one transaction share 12 seconds', () => {
    for (const f of files.filter(
      (file) => file.name > GATE_VERSION && REPLACES.test(strip(file.sql))
    ))
      for (const [, args] of strip(f.sql).matchAll(/:= public\.fn_ca_money_tripwire\(([^)]*)\)/g))
        expect([f.name, args]).toEqual([f.name, "'1970-01-02 00:00:00+00', true"]);
  });

  it('the check itself catches a missing gate, a commented gate and a gate after COMMIT', () => {
    const rule =
      'BEGIN;\nCREATE OR REPLACE FUNCTION public.fn_ca_money_tripwire(p timestamptz) ...;\n';
    const gate = 'DO $p$ BEGIN PERFORM public.fn_ca_money_tripwire_replay_gate(0); END $p$;\n';
    expect(refusal(`${rule}COMMIT;`)).toMatch(/never calls/);
    expect(refusal(`${rule}-- ${gate}COMMIT;`)).toMatch(/never calls/);
    expect(refusal(`${rule}COMMIT;\n${gate}`)).toMatch(/after its COMMIT/);
    expect(refusal(`${rule}${gate}COMMIT;`)).toBeNull();
  });

  it('the gate raises, and neither it nor the replay is open to a browser role', () => {
    const sql = files.find((f) => f.name.startsWith(GATE_VERSION))!.sql;
    expect(sql).toContain("RAISE EXCEPTION 'MONEY_TRIPWIRE_REPLAY_WOULD_FREEZE");
    expect(sql).toContain('public.fn_ca_money_tripwire(v_at, true)');
    for (const fn of [
      'fn_ca_money_tripwire_replay(timestamptz, integer, integer)',
      'fn_ca_money_tripwire_replay_gate(integer)',
    ])
      expect(sql).toContain(
        `REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`
      );
  });

  it('the gate is bounded, and no migration runs the 30-day replay before it commits', () => {
    const sql = files.find((f) => f.name.startsWith(GATE_VERSION))!.sql;
    const start = sql.indexOf('FUNCTION public.fn_ca_money_tripwire_replay_gate(');
    const gate = strip(sql.slice(start, sql.indexOf('$function$;', start)));
    expect(gate).toMatch(/EXIT WHEN v_runs > 0 AND clock_timestamp\(\) - v_t0 > c_start_by/);
    expect(gate).toMatch(/c_start_by constant interval := interval '2 seconds'/);
    expect(gate).not.toMatch(/fn_ca_money_tripwire_replay\(/);
    expect(gate.match(/chip_ledger/g)).toHaveLength(1);
    // The one call a migration may make reads a day in 1970.
    for (const f of files) {
      const calls = strip(f.sql).match(/fn_ca_money_tripwire_replay\([^)]*\)/g) ?? [];
      const live = calls.filter(
        (c) =>
          !/\((timestamptz, integer, integer|\s*p_until[^)]*|'1970-01-02 00:00:00\+00', 1, 1)\)/.test(
            c
          )
      );
      expect([f.name, live]).toEqual([f.name, []]);
    }
  });

  it('CI looks at every migration and proves the burst, a rule that would freeze it, and a real drain', () => {
    const workflow = readFileSync('.github/workflows/migration-pg17-proofs.yml', 'utf8');
    expect(workflow).toContain('- supabase/migrations/**');
    const cases = readFileSync('tests/sql/money-tripwire-2026-12-11/cases-replay.sql', 'utf8');
    expect(cases).toContain("'installs, 1 alert, 0 freeze'");
    expect(cases).toContain("'1/club_bank_send'");
    expect(cases).toContain("'MONEY_TRIPWIRE_REPLAY_WOULD_FREEZE'");
  });
});

describe('the freeze evidence reads and never clears', () => {
  const sql = files.find((f) => f.name.startsWith(GATE_VERSION))!.sql;
  const start = sql.indexOf('FUNCTION public.fn_ca_emergency_money_freeze_evidence()');
  const body = sql.slice(start, sql.indexOf('$function$;', start));
  it('checks the session and the owner before the first read', () => {
    expect(body.indexOf('fn_caller_session_is_live()')).toBeGreaterThan(0);
    expect(body.indexOf('fn_ca_emergency_money_freeze_caller() IS NULL')).toBeLessThan(
      body.indexOf('FROM public.ca_emergency_money_freeze')
    );
  });
  it('is STABLE and names no door that opens or clears a freeze', () => {
    expect(body).toMatch(/^STABLE$/m);
    expect(body).not.toMatch(/freeze_(open|clear)\s*\(|\b(INSERT INTO|UPDATE|DELETE FROM)\b/);
  });
});
