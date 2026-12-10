/**
 * A SATELLITE SEAT EXISTS ONLY AFTER ENTRY CLOSES (incident 8a3db051,
 * 2026-12-10).
 *
 * Satellite 24546108 was flagged for a hand dealt six seconds after its
 * seats + 1 bust while rebuys and the add-on were still open: the seat count
 * did not exist yet. The check now dates the seats from the later of that
 * bust and the frozen plan's entry_closed_at. The engine half of the fix
 * (the entry close holds the deal) is
 * server/src/tournament/theEntryCloseThatFreezesTheSeatsHoldsTheDeal.law.test.ts.
 * Registry: docs/laws.d/a-satellite-seat-exists-only-after-entry-closes.md
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
// The newest definition of the check is the one production runs.
const latest = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .filter((name) =>
    readFileSync(join(MIGRATIONS, name), 'utf8').includes(
      'CREATE OR REPLACE FUNCTION public.fn_ca_satellite_flag_hands_after_seats('
    )
  )
  .at(-1);
const RAW = latest ? readFileSync(join(MIGRATIONS, latest), 'utf8') : '';
const SQL = RAW.replace(/^\s*--.*$/gm, '');
const HANDS = (() => {
  const a = SQL.indexOf(
    'CREATE OR REPLACE FUNCTION public.fn_ca_satellite_flag_hands_after_seats('
  );
  const b = SQL.indexOf('$function$;', a);
  return a >= 0 && b > a ? SQL.slice(a, b) : '';
})();

describe('a satellite seat exists only after entry closes', () => {
  it('the newest definition is one short-lock transaction with live proof', () => {
    expect(latest, 'no migration defines the check').toBeTruthy();
    expect(SQL).toMatch(/^\s*BEGIN;\s*SET LOCAL lock_timeout = '1s';/m);
    expect(SQL.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(RAW).toMatch(/^-- @live-proof: /);
  });

  it('dates the seats from the later of the seat-line bust and the frozen entry close', () => {
    expect(HANDS).toMatch(
      /SELECT min\(e\.entry_closed_at\) INTO v_entry_closed_at\s+FROM public\.tournament_satellite_entitlements e/
    );
    expect(HANDS).toMatch(/tp\.position = p_seats \+ 1/);
    expect(HANDS).toMatch(
      /v_reached_at := GREATEST\(COALESCE\(v_seat_line_at, v_entry_closed_at\), v_entry_closed_at\)/
    );
    expect(HANDS).toMatch(/x\.started_at > v_reached_at/);
    // No plan, no seats: never flagged.
    expect(HANDS).toMatch(/IF v_entry_closed_at IS NULL THEN[\s\S]*?'no_frozen_plan'/);
  });

  it('still alerts once per tournament and never refuses the settlement', () => {
    expect(HANDS).toContain("'critical', 'satellite.hand_dealt_after_seats'");
    expect(HANDS).toMatch(/WHERE NOT EXISTS \(/);
    expect(HANDS).toMatch(/EXCEPTION WHEN OTHERS THEN/);
    expect(HANDS).not.toMatch(/RAISE EXCEPTION/);
  });
});
