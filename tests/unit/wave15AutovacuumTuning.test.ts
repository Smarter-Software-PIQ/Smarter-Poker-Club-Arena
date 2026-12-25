import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATION = resolve(
  import.meta.dirname,
  '../../supabase/migrations/20261216021153_tune_high_churn_tables_autovacuum.sql'
);

const HIGH_CHURN_TABLES = [
  'public.horse_adaptive_observation_batches',
  'public.lightning_hand',
  'public.lightning_hand_player',
  'public.lightning_reservation',
  'public.entry_purchase_idempotency_receipts',
  'public.ca_club_acct_fact',
  'public.action_audit_logs',
  'public.ca_club_tournament_player_daily',
  'public.ca_club_data_fact',
  'public.tournament_obligations',
];

describe('Wave 15C: high-churn table autovacuum tuning', () => {
  const sql = readFileSync(MIGRATION, 'utf8');

  it('tunes aggressive autovacuum on all 10 bloated high-churn tables with bounded timeouts and clean @live-proof:', () => {
    expect(sql).toContain("SET LOCAL lock_timeout = '2s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '8s';");
    for (const tbl of HIGH_CHURN_TABLES) {
      expect(sql).toContain(`ALTER TABLE ${tbl} SET (`);
    }
    expect(sql).toContain('autovacuum_vacuum_scale_factor = 0.02');
    expect(sql).toContain('autovacuum_vacuum_threshold = 500');
    expect(sql).toContain('autovacuum_analyze_scale_factor = 0.01');
    expect(sql).toContain('autovacuum_vacuum_cost_delay = 2');

    const proofLine = sql.split('\n').find((l) => /^\s*--\s*@live-proof:/i.test(l));
    expect(proofLine).toBeTruthy();
    expect(proofLine!.trim().endsWith(';')).toBe(false);
  });
});
