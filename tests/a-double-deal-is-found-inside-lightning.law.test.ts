/**
 * LAW: A DOUBLE DEAL IS FOUND INSIDE LIGHTNING, AND AN ORDINARY LIGHTNING
 * EVENING IS NOT ONE (2026-12-18).
 *
 * fn_detect_double_dealing read every Lightning hand as dealt at its game's one
 * host table, so overlapping hands there were reported all evening, the World
 * Hub spin-sweep answered 500 on every run, and a real double deal would have
 * been one more identifier in that line. Leaving Lightning out would have made
 * the sweep green by looking away.
 *
 * Behaviour is proved by scripts/ci/test-double-deal-detector-postgres.py (CI,
 * server tests shard 2). This pins that the newest definition of the function
 * is the one that proof installs, and the comparisons it makes.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const CREATES =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?fn_detect_double_dealing\s*\(/i;

const newest = readdirSync(MIGRATIONS)
  .filter((name) => /^\d{14}_.*\.sql$/.test(name))
  .sort()
  .filter((name) => CREATES.test(readFileSync(join(MIGRATIONS, name), 'utf8')))
  .at(-1) as string;
const sql = readFileSync(join(MIGRATIONS, newest), 'utf8');
const flat = sql
  .slice(sql.search(CREATES), sql.indexOf('$function$;'))
  .replace(/--[^\n]*/g, '')
  .replace(/\s+/g, ' ');

describe('a double deal is found inside Lightning', () => {
  it('the native proof installs the newest definition, and CI runs it', () => {
    expect(read('scripts/ci/test-double-deal-detector-postgres.py')).toContain(newest);
    expect(read('.github/workflows/ci.yml')).toContain(
      'run: python3 -B scripts/ci/test-double-deal-detector-postgres.py'
    );
  });

  it('compares a Lightning hand inside its instance and never drops Lightning', () => {
    expect(flat).toContain('LEFT JOIN lightning lh ON lh.hand_history_id = h.id');
    expect(flat).toContain('COALESCE(lh.lightning_instance_id, h.table_id) AS lane');
    expect(flat).toContain('JOIN recent b ON b.lane = s.lane AND b.hand_number > a.hand_number');
    const filter = flat.slice(flat.indexOf('WHERE h.created_at'), flat.indexOf('), timeline'));
    expect(filter).toContain('h.ended_at IS NOT NULL');
    expect(filter).not.toMatch(/lightning|lh\./);
  });

  it('still compares a classic hand with a Lightning hand on the same table', () => {
    expect(flat).toContain('JOIN recent c ON c.felt = k.felt AND c.lightning_hand_id IS NULL');
    expect(flat).toContain('JOIN recent l ON l.felt = k.felt AND l.lightning_hand_id IS NOT NULL');
  });

  it('holds a player until a releasing fold or the end of the hand, per game', () => {
    expect(flat).toContain(
      "CASE WHEN lp.fold_type IN ('fast', 'normal') THEN LEAST(lp.folded_at, r.ended_at) ELSE r.ended_at END"
    );
    expect(flat).toContain('PARTITION BY p.cluster_id, p.player_id');
  });

  it('reads Lightning hands by time, never one random uuid lookup per hand', () => {
    // 2026-12-22: the per-hand lookup read 5,075 cold pages and the check was
    // canceled at its 8 s limit in busy hours, twice in a row on two occasions.
    expect(flat).toContain(
      'FROM public.lightning_hand l WHERE l.formed_at > now() - make_interval(mins => GREATEST(p_lookback_mins, 1) + 120)'
    );
    expect(flat.match(/public\.lightning_hand\b(?!_)/g)).toHaveLength(1);
  });

  it('is planned for the window it is asked about', () => {
    expect(flat).toContain("SET plan_cache_mode TO 'force_custom_plan'");
  });
});
