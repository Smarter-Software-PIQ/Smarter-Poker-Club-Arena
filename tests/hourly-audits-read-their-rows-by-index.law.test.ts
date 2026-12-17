/**
 * THE HOURLY AUDITS READ THEIR ROWS BY INDEX (2026-12-17).
 *
 * Registry: docs/laws.d/hourly-audits-read-their-rows-by-index.md
 *
 * After the 2026-12-13 move from Supabase 4XL to 2XL the working set no longer
 * fits in memory, and fn_ca_conservation_sweep (hourly) spent 62 s and 2.2 GB
 * of disk reads per run competing with hand commits. Three of its checks read
 * history to answer a question about today:
 *   - fn_union_governance_check walked every union table/tournament ever made;
 *   - fn_satellite_conservation_audit cast satellite_id on every seat award;
 *   - fn_ca_payout_rows_without_money lost its paid_at index to PostgreSQL 17
 *     (the predicate named NOT NULL user_id, which the planner drops).
 * Migration 20261217184639 gives each an index holding only the rows it asks
 * about. This law keeps those indexes, keeps the satellite read on its index,
 * and keeps the writer whose canonical uuid text makes that read identical.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const ALL = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const NAME = ALL.find((f) => f.endsWith('_hourly_audits_read_their_rows_by_index.sql'));
if (!NAME) throw new Error('the hourly audit index migration is missing');
const code = (file: string): string =>
  readFileSync(join(MIGRATIONS, file), 'utf8')
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('--'))
    .join('\n');

const INDEXES: Array<[string, string]> = [
  ['idx_tournament_payouts_paid_positive', 'public.tournament_payouts (paid_at)'],
  [
    'idx_rake_records_satellite_seat_by_satellite',
    "public.rake_records ((metadata ->> 'satellite_id'))",
  ],
  ['idx_tables_union_game_live', 'public.tables (id)'],
  ['idx_tables_private_union_visible', 'public.tables (id)'],
  ['idx_tournaments_private_union_visible', 'public.tournaments (id)'],
];

const newestDefining = (fn: string): string | undefined => {
  const re = new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${fn}\\s*\\(`, 'i');
  return ALL.filter((f) => re.test(code(f))).pop();
};

describe('the hourly audits read their rows by index', () => {
  it('builds the five indexes concurrently before the verifying transaction', () => {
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

  it('the payout index predicate names no NOT NULL column, and the broken one stays gone', () => {
    const sql = code(NAME);
    const stmt = sql.slice(sql.indexOf('idx_tournament_payouts_paid_positive'));
    const pred = stmt.slice(0, stmt.indexOf(';'));
    expect(pred).toMatch(/WHERE\s+amount\s*>\s*0\s*$/);
    expect(pred).not.toMatch(/user_id/);
    for (const file of ALL.slice(ALL.indexOf(NAME) + 1)) {
      expect(code(file), file).not.toMatch(
        /CREATE\s+INDEX[^;]*idx_tournament_payouts_paid_money\b/i
      );
    }
  });

  it('the governance indexes carry the check’s own predicates', () => {
    const sql = code(NAME).replace(/\s+/g, ' ');
    expect(sql).toContain(
      "idx_tables_union_game_live ON public.tables (id) WHERE union_id IS NOT NULL AND COALESCE(is_private, false) = false AND COALESCE(is_deleted, false) = false AND status NOT IN ('closed', 'deleted')"
    );
    expect(sql).toContain(
      'idx_tables_private_union_visible ON public.tables (id) WHERE COALESCE(is_private, false) AND union_id IS NOT NULL'
    );
    expect(sql).toContain(
      'idx_tournaments_private_union_visible ON public.tournaments (id) WHERE COALESCE(is_private, false) AND union_id IS NOT NULL'
    );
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

  it('the newest satellite audit reads seat awards by satellite text, never by casting every award', () => {
    const file = newestDefining('fn_satellite_conservation_audit');
    expect(file).toBeDefined();
    const sql = code(file!);
    const body = sql.slice(sql.search(/FUNCTION\s+public\.fn_satellite_conservation_audit/i));
    expect(body).toMatch(
      /r\.metadata->>'satellite_id'\s*=\s*ANY\s*\(ARRAY\(SELECT sats\.id::text FROM sats\)\)/
    );
    expect(body).not.toMatch(/\(r\.metadata->>'satellite_id'\)::uuid\s+IN\s*\(/);
    // the seat legs are summed once by satellite, never per satellite by LIKE
    expect(body).toMatch(/seat_pool AS \(/);
    expect(body).not.toMatch(/idempotency_key\s+LIKE/i);
  });

  it('the seat award writer stores satellite_id from a uuid, so its text is canonical', () => {
    const file = newestDefining('fn_award_satellite_seat');
    expect(file).toBeDefined();
    const sql = code(file!);
    const body = sql.slice(sql.search(/FUNCTION\s+public\.fn_award_satellite_seat\s*\(/i));
    expect(body).toMatch(/p_satellite_id\s+uuid/i);
    expect(body).toMatch(/'satellite_id',\s*p_satellite_id\b/);
  });
});
