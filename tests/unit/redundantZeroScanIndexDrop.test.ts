/**
 * Permanent corpus law & safety guards for Wave 3 DB hardening migrations:
 * - 20261202214043: fn_ca_promo_integrity_finish_event owed-lot & global lock-order guards,
 *   and fn_ca_promo_profit_capture_cash per-player place prelock scoping.
 * - 20261202214535: fn_cash_session_open per-game start_basis isolation and
 *   fn_cash_session_close per-(player, game_scope) advisory serialization.
 * - 20261202214919: fn_cash_effective_buyin additive floor_expires_at / floor_remaining_seconds.
 * - 20261202215132: guarded drop of two proven-redundant zero-scan hot-table indexes.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIG_DIR = join(process.cwd(), 'supabase/migrations');

function readMig(name: string): string {
  return readFileSync(join(MIG_DIR, name), 'utf8');
}

function latestMigrationDefining(fnName: string): { file: string; sql: string } {
  const files = readdirSync(MIG_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  let match: { file: string; sql: string } | null = null;
  const rx = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${fnName}\\s*\\(`,
    'i'
  );
  for (const file of files) {
    const sql = readMig(file);
    if (rx.test(sql)) match = { file, sql };
  }
  if (!match) throw new Error(`No migration defines ${fnName}`);
  return match;
}

describe('Wave 3 DB sibling hardening and zero-scan index hygiene laws', () => {
  it('latest fn_ca_promo_integrity_finish_event skips owed charges and prelocks cases in global id order', () => {
    const latest = latestMigrationDefining('fn_ca_promo_integrity_finish_event');
    expect(latest.file >= '20261202214043').toBe(true);
    expect(latest.sql).toContain('fn_ca_promo_profit_event_charge_is_owed');
    expect(latest.sql).toContain('ORDER BY k.id');
  });

  it('latest fn_ca_promo_profit_capture_cash scopes prelocks to dealt participants at their own hand place', () => {
    const latest = latestMigrationDefining('fn_ca_promo_profit_capture_cash');
    expect(latest.file >= '20261202214043').toBe(true);
    expect(latest.sql).toContain('COALESCE((p_places->>h.user_id::text)::uuid,p_table)');
    expect(latest.sql).toContain('COALESCE((p_places->>g2.user_id::text)::uuid,p_table)');
  });

  it('latest fn_cash_session_open scopes start_basis carry-over per game, never across games at same stakes', () => {
    const latest = latestMigrationDefining('fn_cash_session_open');
    expect(latest.file >= '20261202214535').toBe(true);
    expect(latest.sql).toContain('s.cluster_id = v_t.cluster_id');
    expect(latest.sql).toContain('s.table_id = p_table_id');
  });

  it('latest fn_cash_session_close serializes concurrent cash-outs per (player, game_scope) and keeps v_prior_left_at', () => {
    const latest = latestMigrationDefining('fn_cash_session_close');
    expect(latest.file >= '20261202214535').toBe(true);
    expect(latest.sql).toContain("pg_advisory_xact_lock(hashtextextended('cash_rejoin:'");
    expect(latest.sql).toContain('v_prior_left_at');
  });

  it('latest fn_cash_effective_buyin exposes floor_expires_at and floor_remaining_seconds without capping v_eff at v_max', () => {
    const latest = latestMigrationDefining('fn_cash_effective_buyin');
    expect(latest.file >= '20261202214919').toBe(true);
    expect(latest.sql).toContain('floor_expires_at');
    expect(latest.sql).toContain('floor_remaining_seconds');
    expect(latest.sql).toContain('GREATEST(v_max, v_eff)');
  });

  it('20261202215132 drops only the two proven-redundant zero-scan indexes with unique/constraint and covering-index guards', () => {
    const sql = readMig('20261202215132_drop_two_redundant_zero_scan_hot_table_indexes.sql');
    const drops = [...sql.matchAll(/^DROP INDEX IF EXISTS public\.([a-z0-9_]+);$/gm)].map(
      (m) => m[1]
    );
    expect(drops.sort()).toEqual([
      'idx_ca_hand_facts_user_cash_opportunities',
      'idx_wallet_tx_club_data_tournament_user_window',
    ]);
    expect(sql).toMatch(/i\.indisunique OR i\.indisprimary OR i\.indisexclusion/);
    expect(sql).toMatch(/pg_constraint c WHERE c\.conindid/);
    expect(sql).toContain('public.ca_hand_facts_cash_member_time_cover');
    expect(sql).toContain('public.idx_ca_hand_facts_user_time');
    expect(sql).toContain('public.idx_wallet_tx_club_data_player_window');
    expect(sql).not.toMatch(
      /CREATE OR REPLACE FUNCTION|^\s*(GRANT|REVOKE)\b|DROP\s+(TABLE|FUNCTION|TRIGGER|CONSTRAINT)/im
    );
  });
});
