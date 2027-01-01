import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * A SATELLITE'S FIELD IS MEASURED IN THE SEATS ITS POOL FUNDS (2026-12-27).
 *
 * The rebuy rule for a thin field (owner, 2026-12-27) reads the paid places from
 * fn_ca_rebuy_field_depth. It counted a satellite as a percent of its entries:
 * 5 places for a pool that paid 11. The newest body must read the frozen ticket
 * terms, whichever migration writes it.
 */
const DIR = resolve(__dirname, '../supabase/migrations');

describe('the field depth of a satellite', () => {
  it('reads the frozen ticket terms in the newest definition', () => {
    let newest = '';
    for (const file of readdirSync(DIR)
      .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= '20261227061845')
      .sort()) {
      const text = readFileSync(resolve(DIR, file), 'utf8');
      const re =
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_ca_rebuy_field_depth\s*\([\s\S]*?AS\s+(\$[a-z_]*\$)([\s\S]*?)\1/gi;
      for (const m of text.matchAll(re)) newest = m[2];
    }
    expect(newest).toContain('tournament_satellite_economic_snapshots');
    expect(newest).toContain('e.configured_seats');
    expect(newest).toMatch(/floor\(COALESCE\(t\.prize_pool, 0\) \/ e\.ticket_value\)/);
  });
});
