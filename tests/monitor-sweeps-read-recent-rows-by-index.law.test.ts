/**
 * MONITOR SWEEPS READ RECENT ROWS BY INDEX (2026-12-17).
 *
 * After the 2026-12-13 move to 2XL (32 GB, 150 MiB/s disk) a watch that scans a
 * whole table competes with every hand commit and seat write. Migration
 * 20261217164152 gives tournaments and tournament_payouts a created_at index,
 * gives tournament_knockout_candidates a resolved_at index, and rewrites
 * fn_ca_knockout_door_stalled (hourly, inside fn_ca_conservation_sweep) to read
 * through it instead of aggregating 2.19M rows with a per-row tournaments lookup.
 * This law keeps the indexes, keeps them out of reach of a later DROP, and keeps
 * the newest knockout-door definition on its index.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const ALL = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const NAME = ALL.find((f) => f.endsWith('_monitor_sweeps_read_recent_rows_by_index.sql'));
if (!NAME) throw new Error('the monitor sweep index migration is missing');
const code = (file: string): string =>
  readFileSync(join(MIGRATIONS, file), 'utf8')
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('--'))
    .join('\n');

const INDEXES: Array<[string, string]> = [
  ['idx_tournaments_created_at', 'public.tournaments (created_at)'],
  ['idx_tournament_payouts_created_at', 'public.tournament_payouts (created_at)'],
  [
    'idx_tournament_knockout_candidates_resolved_at',
    'public.tournament_knockout_candidates (resolved_at)',
  ],
];

describe('monitor sweeps read recent rows by index', () => {
  it('builds the three indexes concurrently before the verifying transaction', () => {
    const sql = code(NAME);
    const begin = sql.indexOf('\nBEGIN;');
    expect(begin).toBeGreaterThan(0);
    for (const [name, on] of INDEXES) {
      const at = sql.indexOf(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name}`);
      expect(at, name).toBeGreaterThanOrEqual(0);
      expect(at, name).toBeLessThan(begin);
      expect(sql, name).toContain(on);
      expect(sql.slice(begin), name).toContain(`'${name}'`);
    }
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
  });

  it('no later migration drops them', () => {
    for (const file of ALL.slice(ALL.indexOf(NAME) + 1)) {
      const sql = code(file);
      for (const [name] of INDEXES) {
        expect(sql, `${file} drops ${name}`).not.toMatch(
          new RegExp(
            `DROP\\s+INDEX\\s+(CONCURRENTLY\\s+)?(IF\\s+EXISTS\\s+)?(public\\.)?${name}\\b`,
            'i'
          )
        );
      }
    }
  });

  it('the newest knockout-door definition reads candidates only by resolved_at', () => {
    const defs = ALL.map((f) => code(f)).filter((s) =>
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_ca_knockout_door_stalled\s*\(/i.test(s)
    );
    const last = defs[defs.length - 1];
    const body = last.slice(last.search(/FUNCTION\s+public\.fn_ca_knockout_door_stalled/i));
    const fn = body.slice(0, body.indexOf('$function$', body.indexOf('$function$') + 10));
    const reads = fn.match(/FROM public\.tournament_knockout_candidates \w+\s+WHERE [^\n]*/g) ?? [];
    expect(reads.length).toBeGreaterThan(0);
    for (const r of reads) expect(r, r).toMatch(/resolved_at IS (NOT )?NULL/);
    expect(fn).not.toMatch(/FROM public\.tournament_knockout_candidates \w+\s*\n\s*--/);
  });
});
