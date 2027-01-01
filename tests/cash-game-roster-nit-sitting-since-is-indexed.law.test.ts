/**
 * LAW: fn_nit_sitting_since per-hand cash_game_roster lookups are backed by a covering
 * composite index across all visits ((game_id, user_id, joined_at) INCLUDE (left_at)).
 *
 * Incident: `hand-gap-load-next-hand-inputs-20261229` / `nit-sitting-since-roster-index-20261229`
 * On 2026-12-29, `EXPLAIN (ANALYZE, BUFFERS)` on `public.fn_nit_status('b1be3603-...')`
 * (`PLO5 0.10/0.25 Classic`) read 19,726 shared buffers (158 MB, 62.35 ms) per hand because
 * `public.cash_game_roster` only indexed `(game_id, user_id)` with `WHERE left_at IS NULL`,
 * forcing `fn_nit_sitting_since` (`WHERE r.game_id = p_game_id AND r.user_id = p_user_id`
 * ordered by `r.joined_at` reading `r.left_at`) into a 2,205-buffer heap scan of the entire
 * game's historical visits for every seated player on every hand.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATION_FILE = '20261229041700_cash_game_roster_nit_sitting_since_cover_index.sql';
const INDEX_NAME = 'idx_cash_game_roster_game_user_joined_cover';

describe('LAW: cash_game_roster nit sitting_since lookups stay covered by a concurrent composite index', () => {
  it('installs idx_cash_game_roster_game_user_joined_cover concurrently without partial left_at filter and never drops it', () => {
    const migDir = join(ROOT, 'supabase', 'migrations');
    const files = readdirSync(migDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    expect(files).toContain(MIGRATION_FILE);

    const sql = readFileSync(join(migDir, MIGRATION_FILE), 'utf8');
    expect(sql).toMatch(
      /CREATE\s+INDEX\s+CONCURRENTLY\s+IF\s+NOT\s+EXISTS\s+idx_cash_game_roster_game_user_joined_cover\s+ON\s+public\.cash_game_roster\s*\(\s*game_id\s*,\s*user_id\s*,\s*joined_at\s*\)\s*INCLUDE\s*\(\s*left_at\s*\)\s*;/i
    );
    // Must cover closed historical visits too (fn_nit_sitting_since lags left_at across sittings): no WHERE left_at IS NULL!
    const createStmt = sql.slice(0, sql.indexOf('BEGIN;')).replace(/--.*$/gm, '');
    expect(createStmt).not.toMatch(/WHERE\s*\(?\s*left_at\s+IS\s+NULL/i);
    expect(sql).toContain('@live-proof:');

    // No later migration may drop this covering index.
    const afterIdx = files.indexOf(MIGRATION_FILE);
    for (const later of files.slice(afterIdx + 1)) {
      const laterSql = readFileSync(join(migDir, later), 'utf8');
      expect(laterSql, later).not.toMatch(
        new RegExp(`DROP\\s+INDEX\\b[^;]*\\b${INDEX_NAME}\\b`, 'i')
      );
    }
  });
});
