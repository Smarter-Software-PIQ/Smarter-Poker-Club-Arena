import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATION = 'supabase/migrations/20261215070000_wave2_hot_path_indexes_and_autovacuum.sql';

describe('Wave 2C database hot-path indexes and autovacuum hardening', () => {
  const sql = readFileSync(join(ROOT, MIGRATION), 'utf8');

  it('creates all 6 hot-path indexes CONCURRENTLY outside BEGIN..COMMIT and validates indisvalid inside the transaction', () => {
    const beginAt = sql.indexOf('BEGIN;');
    expect(beginAt).toBeGreaterThan(0);
    const preamble = sql.slice(0, beginAt);
    const body = sql.slice(beginAt);

    const requiredIndexes = [
      'idx_engine_maintenance_thaws_release_target',
      'idx_cash_game_waitlist_user_status',
      'idx_ca_promo_profit_head_components_tourn_user',
      'idx_ca_promo_profit_head_components_head_gen',
      'idx_ca_hand_player_stat_created_user',
      'idx_horse_capture_pending_order',
    ];
    for (const idx of requiredIndexes) {
      expect(preamble).toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${idx}`);
      expect(body).toContain(`'${idx}'`);
    }
    expect(body).toContain("SET LOCAL lock_timeout = '1s';");
    expect(body).toContain("SET LOCAL statement_timeout = '5s';");
    expect(body).toContain('IF v_valid_count <> 6 THEN');
  });

  it('configures tighter autovacuum scale factors on all 4 high-churn bloated tables and carries a live-proof predicate', () => {
    expect(sql).toContain('-- @live-proof:');
    for (const tbl of [
      'cash_game_waitlist',
      'tournament_rake_settlements',
      'tournament_payouts',
      'operational_alert_events',
    ]) {
      expect(sql).toContain(
        `ALTER TABLE public.${tbl}\n  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);`
      );
    }
  });
});
