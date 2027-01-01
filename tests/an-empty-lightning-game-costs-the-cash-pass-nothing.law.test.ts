/**
 * LAW: AN EMPTY LIGHTNING GAME COSTS THE CASH PASS NOTHING (2026-12-26).
 *
 * The cash controller asks its pass every five seconds. It was the third
 * heaviest call on the database (38.6 hours in 13 days) because twelve empty
 * Lightning-capable games were each read in full to decide nothing, and because
 * finding the open games read every closed table of 240 disabled ones.
 * Whichever migration writes these two functions last must keep both answers cheap.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = 'supabase/migrations';
function newest(name: string): string {
  const open = `CREATE OR REPLACE FUNCTION public.${name}(`;
  for (const file of readdirSync(DIR).sort().reverse()) {
    const sql = readFileSync(`${DIR}/${file}`, 'utf8');
    const at = sql.lastIndexOf(open);
    if (at >= 0) return sql.slice(at, sql.indexOf('$function$;', at));
  }
  throw new Error(`${name} is not in the migrations`);
}

describe('the cash pass', () => {
  it('answers an empty must-move game before the full Lightning reading', () => {
    const drive = newest('fn_cash_cluster_lightning_drive');
    const early = drive.indexOf('fn_cash_cluster_live_eligible(g.id) = 0');
    expect(early).toBeGreaterThan(0);
    expect(early).toBeLessThan(drive.indexOf('fn_cash_cluster_lightning_state(g.id)'));
    // Never for a game that has something to decide or to clear.
    const guard = drive.slice(drive.lastIndexOf('IF g.cluster_mode', early), early);
    for (const kept of [
      "= 'must_move'",
      'lightning_on_condition_since IS NULL',
      'always_on',
      'lightning_cluster_drain',
    ])
      expect(guard).toContain(kept);
  });

  it('finds an open table through the indexes of the few that are open', () => {
    const list = newest('fn_cash_clusters_to_tick');
    expect(list).toContain("coalesce(t.lifecycle, '') <> 'closed'");
    expect(list).toContain("t.lifecycle = 'closed' AND t.status <> 'closed'");
  });
});
