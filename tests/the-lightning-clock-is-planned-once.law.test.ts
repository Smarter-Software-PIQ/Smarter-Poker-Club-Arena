import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * THE LIGHTNING CLOCK IS PLANNED ONCE (2026-12-25).
 *
 * Postgres plans every query of a LANGUAGE sql function again on every call that comes from inside another
 * function. The Lightning clock is one long query, so each nested call cost about 11 ms to plan and well under 1 ms to
 * run, and every cash floor check asks it several times a table. As plpgsql it keeps its plan for the session.
 * The next migration that rewrites one of these bodies must keep it plpgsql.
 *
 * And the Horse fleet reading asks the shared fee plan only about fees that are not captured.
 */
const DIR = join(__dirname, '..', 'supabase', 'migrations');
const PLANNED_ONCE = [
  'fn_lightning_prime_time_state',
  'fn_lightning_prime_time_active',
  'fn_lightning_prime_time_target',
  'fn_lightning_prime_time_table',
  'fn_cash_cluster_human_demand',
  'fn_ca_horse_lightning_pool_room',
  'fn_ca_horse_lightning_pool_full',
  'fn_ca_lightning_pool_needs_ring',
];
const FLEET = 'fn_ca_horse_fleet_metrics';
const FIRST = '20261225162410';

/** The newest definition of each function: header (up to the body) and body. */
function newestDefinitions(): Map<string, { file: string; head: string; body: string }> {
  const out = new Map<string, { file: string; head: string; body: string }>();
  const names = [...PLANNED_ONCE, FLEET];
  const files = readdirSync(DIR)
    .filter((f) => f.endsWith('.sql') && f.slice(0, 14) >= FIRST)
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(DIR, file), 'utf8');
    for (const name of names) {
      if (!sql.includes(name)) continue;
      const re = new RegExp(
        `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\(`,
        'gi'
      );
      for (let m = re.exec(sql); m; m = re.exec(sql)) {
        const rest = sql.slice(m.index);
        const open = /\bAS\s+(\$\w*\$)/i.exec(rest);
        if (!open) continue;
        const start = open.index + open[0].length;
        out.set(name, {
          file,
          head: rest.slice(0, open.index),
          body: rest.slice(start, rest.indexOf(open[1], start)),
        });
      }
    }
  }
  return out;
}

describe('the Lightning clock is planned once', () => {
  const defs = newestDefinitions();

  it.each(PLANNED_ONCE)('%s keeps its plan (plpgsql)', (name) => {
    const def = defs.get(name);
    expect(def, `${name} is not defined from ${FIRST} on`).toBeDefined();
    expect(def!.head, `${def!.file} makes ${name} a LANGUAGE sql function again`).toMatch(
      /LANGUAGE\s+plpgsql/i
    );
  });

  it('the Horse fleet reading drops captured fees before it asks the fee plan', () => {
    const body = defs.get(FLEET)!.body.replace(/--[^\n]*/g, '');
    const kept = /uncaptured\s+AS\s+MATERIALIZED\s*\(([\s\S]*?)\n {2}\)/.exec(body);
    expect(kept?.[1]).toMatch(/IS DISTINCT FROM 'captured'/);
    expect(kept?.[1]).not.toContain('owner_direct_fee_close_ready');
    expect(body.match(/owner_direct_fee_close_ready/g)).toHaveLength(1);
    expect(body).toMatch(
      /FROM uncaptured f\s+WHERE NOT smarter_private\.owner_direct_fee_close_ready\(f\.id\)/
    );
  });
});
