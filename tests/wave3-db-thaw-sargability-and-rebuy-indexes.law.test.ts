import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATION =
  'supabase/migrations/20261215201459_wave3_thaw_index_sargability_and_rebuy_hot_path_indexes.sql';

describe('Wave 3C database sargable thaw predicates and rebuy/promo/capture hot-path indexes', () => {
  const sql = readFileSync(join(ROOT, MIGRATION), 'utf8');

  it('creates all 7 hot-path indexes CONCURRENTLY outside BEGIN..COMMIT and validates indisvalid/indisready/indislive inside the transaction', () => {
    const beginAt = sql.indexOf('\nBEGIN;\n');
    expect(beginAt).toBeGreaterThan(0);
    const preamble = sql.slice(0, beginAt);
    const body = sql.slice(beginAt);

    const requiredIndexes = [
      'idx_horse_capture_unfinished_order',
      'idx_ca_promo_integrity_event_lots_charge',
      'idx_ca_promo_profit_event_lots_charge',
      'idx_ca_promo_event_principal_lots_charge_all',
      'idx_tournament_paid_stack_custody_receipts_reserved',
      'idx_tournament_payouts_tourn_user_unpaid',
      'idx_accounting_conversations_conv_parties_cover',
    ];
    for (const idx of requiredIndexes) {
      expect(preamble).toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${idx}`);
      expect(body).toContain(`'${idx}'`);
    }
    expect(body).toContain("SET LOCAL lock_timeout = '1s';");
    expect(body).toContain("SET LOCAL statement_timeout = '5s';");
    expect(body).toContain('IF v_valid_count <> 7 THEN');
    expect(body).toContain('DROP INDEX IF EXISTS public.idx_horse_capture_pending_order;');
    expect(body).toContain(
      'DROP INDEX IF EXISTS public.idx_ca_promo_profit_head_components_tourn_user;'
    );
  });

  it('pins exact pre-images, post-images, sargable v_now thaw bounds, probe, and live-proof for both patched functions', () => {
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_active_maintenance_release_boundary()=05b537b57c9f51a5164e20a1cd0e67e0'
    );
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_ca_table_stall_watch_tick(bigint)=980cdfbbe5a92639073a394d8c824f56'
    );
    expect(sql).toContain(
      '-- @replaces-md5: smarter_private.original_inventory_proof_sources_match()=4c071fd9f434ab6ca1da7830dc997644'
    );
    expect(sql).toContain('cfbf54996273ce2c33e29ebb8023520f');
    expect(sql).toContain('b9ea228e49fbe79328565997eb3a4d3f');
    expect(sql).toContain('42c261945f2b137a285ff3cfd57894ab');
    expect(sql).toContain('AND t.release_target_at > v_now');
    expect(sql).toContain('-- @probe-for: public.fn_active_maintenance_release_boundary');
    expect(sql).toContain('-- @probe-for: smarter_private.original_inventory_proof_sources_match');
    expect(sql).toContain('-- @probe-exempt: public.fn_ca_table_stall_watch_tick');
    expect(sql).toContain('-- @live-proof:');
  });
});
