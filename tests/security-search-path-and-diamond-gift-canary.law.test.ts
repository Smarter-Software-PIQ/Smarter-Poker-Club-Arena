import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('Security search_path pinning & diamond gift cap canary', () => {
  it('pins search_path on all 12 advisor functions, revokes internal horse audits, and ends on real COMMIT;', () => {
    const sql = read(
      'supabase/migrations/20261215024500_pin_mutable_search_path_and_revoke_internal_horse_audits.sql'
    );
    expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(sql).toContain('SET search_path = pg_catalog, public');
    for (const fn of [
      'public.fn_ca_club_acct_before_snapshot(xid, pg_snapshot)',
      'public.fn_ca_club_acct_in_snapshot(xid, pg_snapshot)',
      'public.fn_diamond_kind_bucket(text, text, text, bigint)',
      'public.fn_gto_v31_public215_keys(jsonb, text[])',
      'public.fn_messenger_continuity_visible(uuid, uuid)',
      'public.fn_union_pnl_touched_registrations(timestamp with time zone, timestamp with time zone, boolean)',
      'public.fn_union_pnl_tournament_entry_club_of(text, numeric, uuid, uuid, uuid, jsonb)',
      'public.sp_ca_promo_profit_hourly_sweep(integer)',
      'public.sp_ca_resolve_settled_financial_alerts_in_pages(integer, integer)',
      'public.sp_drain_daily_challenge_event_outbox(integer, integer, integer)',
      'public.sp_union_pnl_projection_build(integer, integer, integer, integer)',
      'smarter_private.weekly_prep_shard(integer, integer)',
      'public.ca_horse_audit_watch_status(integer)',
      'public.ca_horse_daily_audit(integer)',
    ]) {
      expect(sql).toContain(fn);
    }
    expect(sql).toContain('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated');
  });

  it('guards diamond gift cap check against bigint journal widening regressions', () => {
    const sql = read(
      'supabase/migrations/20261214213812_a_gift_cap_check_reads_the_wide_diamond_journal.sql'
    );
    expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(sql).toContain('ABS(NEW.amount)::integer');
    expect(sql).toContain('IF NEW.amount < -2147483647 THEN');
    expect(sql).toContain('fn_check_anti_farming_gift_cap');
  });
});
