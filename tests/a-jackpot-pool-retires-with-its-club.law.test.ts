import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A JACKPOT POOL RETIRES WITH ITS CLUB, AND ITS LEGS ARE READ ONCE (2026-12-30).
 *
 * bbj_pools has no foreign key to clubs. The certification clean-up deleted
 * clubs and left 8,387 pools active, and the hourly meter added up all
 * 14,653,340 legs of the union pool every run.
 */
const DIR = join(__dirname, '..', 'supabase/migrations');
const FIRST = '_a_jackpot_pool_is_read_once_and_retires_with_its_club.sql';
const files = readdirSync(DIR).sort();
const since = files.slice(files.findIndex((f) => f.endsWith(FIRST)));
const code = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const functions = since.flatMap((f) =>
  [
    ...code(readFileSync(join(DIR, f), 'utf8')).matchAll(
      /CREATE (?:OR REPLACE )?FUNCTION\s+([\w.]+)[\s\S]*?AS (\$\w*\$)([\s\S]*?)\2/gi
    ),
  ].map((m) => ({ file: f, name: m[1], body: m[3] }))
);
const latest = (name: string) => functions.filter((f) => f.name === `public.${name}`).at(-1)!.body;

describe('a jackpot pool retires with its club', () => {
  it('every function that deletes a club retires its pool first', () => {
    // The certification clean-up is patched in place, so its new text is the replacement itself.
    const patch = code(readFileSync(join(DIR, since[0]), 'utf8'));
    const patched = patch.slice(patch.indexOf('DO $retire$'), patch.indexOf('END $retire$'));
    const deleters = [
      ...functions.filter((f) => /DELETE FROM (?:public\.)?clubs\b/i.test(f.body)),
      {
        file: since[0],
        name: 'public.fn_ca_retire_certification_club',
        body: patched.slice(patched.indexOf('CERTIFICATION_POOL_HOLDS_CHIPS')),
      },
    ];
    for (const f of deleters) {
      const retires = f.body.search(/UPDATE (?:public\.)?bbj_pools SET status = 'retired'/i);
      expect(retires, `${f.name} in ${f.file}`).toBeGreaterThan(-1);
      expect(retires).toBeLessThan(f.body.search(/DELETE FROM (?:public\.)?clubs\b/i));
    }
  });

  it('the hourly meter reads a pool through its kept legs, never the whole history', () => {
    const meter = latest('fn_bbj_meter_read_moved_pools');
    expect(meter).toContain('public.fn_bbj_read_pool_banks(p.id)');
    expect(meter).not.toMatch(/fn_bbj_reconcile\(p\.id\)/);
    expect(meter).toContain("WHERE b.status = 'active'");
  });

  it('keeps only legs older than every open transaction, and proves them whole each day', () => {
    const read = latest('fn_bbj_read_pool_banks');
    expect(read).toContain(
      "LEAST(now() - interval '6 hours', COALESCE(min(a.xact_start), now()) - interval '1 minute')"
    );
    expect(read).toContain('FROM pg_stat_activity a WHERE a.xact_start IS NOT NULL');
    expect(read).toContain("k.whole_at < v_now - interval '23 hours'");
    expect(read.match(/l\.created_at >= v_lower/g)).toHaveLength(3);
  });
});
