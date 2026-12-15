/**
 * PRIZE LIABILITY COVERING INDEXES KEEP FUNDING WATCH SUB-SECOND (2026-12-15)
 *
 * Pins the two partial covering indexes on `public.chip_ledger` created in
 * `20261215162309_prize_liability_covering_indexes_for_funding_watch.sql`:
 *
 *  1. `idx_chip_ledger_prize_liability_to_cover` covers `gtd_to` in
 *     `fn_ca_free_buy_funding_watch()` and `fn_ca_guarantee_funding()`.
 *  2. `idx_chip_ledger_prize_liability_from_cover` covers `gtd_from` in
 *     `fn_ca_free_buy_funding_watch()` and `fn_ca_guarantee_funding()`.
 *  3. Both are built `CONCURRENTLY` with a valid `@live-proof:` (no trailing `;`)
 *     and no later migration drops either index.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase/migrations');
const FIX_FILE = '20261215162309_prize_liability_covering_indexes_for_funding_watch.sql';
const sql = readFileSync(join(MIG_DIR, FIX_FILE), 'utf8');

describe('prize_liability covering indexes for funding watch (20261215162309)', () => {
  it('builds both partial covering indexes CONCURRENTLY with valid live-proof and bounded validation', () => {
    expect(sql).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_ledger_prize_liability_to_cover'
    );
    expect(sql).toContain('INCLUDE (amount, from_type, from_entity_id, category)');
    expect(sql).toContain(
      "WHERE (to_type = 'prize_liability' AND COALESCE(status, 'posted') = 'posted')"
    );

    expect(sql).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_ledger_prize_liability_from_cover'
    );
    expect(sql).toContain('INCLUDE (amount, to_type, category)');
    expect(sql).toContain(
      "WHERE (from_type = 'prize_liability' AND COALESCE(status, 'posted') = 'posted')"
    );

    const liveProofLine = sql.split('\n').find((l) => l.startsWith('-- @live-proof:'));
    expect(liveProofLine).toBeDefined();
    expect(liveProofLine!.trim().endsWith(';')).toBe(false);

    expect(sql).toContain("SET LOCAL lock_timeout = '2s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '8s';");
    expect(sql).toContain('v_valid_count IS DISTINCT FROM 2');
  });

  it('no later migration drops either prize_liability covering index', () => {
    const later = readdirSync(MIG_DIR)
      .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f > FIX_FILE)
      .sort();
    for (const f of later) {
      const body = readFileSync(join(MIG_DIR, f), 'utf8');
      expect(
        body,
        `${f}: must not drop idx_chip_ledger_prize_liability_to_cover or idx_chip_ledger_prize_liability_from_cover`
      ).not.toMatch(/\bDROP\s+INDEX\b[\s\S]*idx_chip_ledger_prize_liability_(?:to|from)_cover/i);
    }
  });
});
