import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/* Owner order December 27, 2026: no horse plays a heads-up match over 10 chips
   until the heads-up fixes for Rick0461 are live and proven. Every horse, a
   Play Again rematch included, is seated by this one door. Lifting the order
   deletes the block and this file in the same pull request. */
const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const DOOR =
  /CREATE OR REPLACE FUNCTION public\.fn_seat_horse_in_seat_first_game\s*\([\s\S]*?\$function\$;/gi;

describe('LAW: horses sit out heads-up matches over 10 chips', () => {
  it('the newest seat-first horse door refuses them before it takes the platform lock', () => {
    const doors = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql') && f >= '20261227222123')
      .sort()
      .flatMap((f) => readFileSync(join(MIGRATIONS, f), 'utf8').match(DOOR) ?? []);
    const door = doors.at(-1) ?? '';
    expect(door).toMatch(
      /t\.max_players=2\s+AND COALESCE\(t\.buy_in_amount,0\)\+COALESCE\(t\.buy_in_fee,0\)>10\b/
    );
    const refusal = door.indexOf("'reason','horse_heads_up_limit'");
    expect(refusal).toBeGreaterThan(0);
    expect(refusal).toBeLessThan(door.indexOf('fn_ca_lock_tournament_seat_acquisition'));
  });
});
