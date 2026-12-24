/**
 * A FOLDED LIGHTNING HAND SETTLES AFTER A LATER WIN (2026-12-24)
 *
 * A promo player folds, is dealt a new hand, wins it, and it settles first.
 * Their locked chips have risen, and the older hand was refused against its
 * own older stack and then voided. Both promo doors now carry later settled
 * results into both ends of the hand (20261224032509). This keeps any later
 * migration that rewrites a door from dropping that. Behaviour:
 * scripts/ci/test-a-folded-lightning-hand-settles-after-a-later-win-postgres.py.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const FIX = '20261224032509_a_folded_lightning_hand_settles_after_a_later_win.sql';
const DOORS = ['fn_ca_promo_accept_cash_hand', 'fn_ca_promo_integrity_accept_hand'];

/** Doors a migration writes in full without the later results. */
function dropped(sql: string): string[] {
  return DOORS.filter((door) => {
    const body = sql.match(
      new RegExp(
        `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+public\\.${door}\\b[\\s\\S]*?AS\\s+(\\$[a-z_]*\\$)([\\s\\S]*?)\\1`,
        'i'
      )
    );
    return body !== null && !body[2].includes('fn_ca_promo_position_stacks(');
  });
}

describe('a folded Lightning hand settles after a later win', () => {
  const fix = readFileSync(join(MIGRATIONS, FIX), 'utf8');

  it('carries later results into both ends of the hand', () => {
    expect(fix).toContain("'stack_before', (e.value->>'stack_before')::numeric + later.net");
    expect(fix).toContain("'stack', (e.value->>'stack')::numeric + later.net");
  });

  it('is kept by every later migration that rewrites a door', () => {
    const later = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f > FIX);
    expect(
      later.flatMap((f) =>
        dropped(readFileSync(join(MIGRATIONS, f), 'utf8')).map((door) => `${f}: ${door}`)
      )
    ).toEqual([]);
  });

  it('would catch a rewrite that drops it', () => {
    const rewrite = `CREATE OR REPLACE FUNCTION public.${DOORS[0]}(a uuid) RETURNS void AS $f$ BEGIN END $f$;`;
    expect(dropped(rewrite)).toEqual([DOORS[0]]);
  });
});
