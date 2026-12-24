import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/20261224035100_funnel_hardening_voip_cache_risk_summary_and_velocity_cap.sql'
);

describe('Law: funnel hardening locks VoIP cache, velocity cap, 4-referral risk summary, and no redundant login #3 enqueue', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');

  it('creates public.phone_line_type_cache with RLS and service_role-only grants', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.phone_line_type_cache');
    expect(sql).toContain('ALTER TABLE public.phone_line_type_cache ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain(
      'REVOKE ALL ON TABLE public.phone_line_type_cache FROM PUBLIC, anon, authenticated, service_role'
    );
  });

  it('enforces a 24h velocity soft-cap of 10 instant Midway referral payouts per inviter', () => {
    expect(sql).toContain('REFERRAL_VELOCITY_SOFT_CAP_20261224');
    expect(sql).toContain("r.paid_at >= now() - interval '24 hours'");
    expect(sql).toContain('>= 10 THEN');
  });

  it('removes redundant login #3 arena_phone_reminder enqueue and exposes reusable DM dedup helper', () => {
    expect(sql).toContain('smarter_private.social_message_already_sent');
    expect(sql).toContain(
      "position('arena_phone_reminder' in pg_get_functiondef('smarter_private.on_auth_sign_in()'::regprocedure)) = 0"
    );
  });

  it('surfaces eligible_four_plus_candidates and active-play summary in owner overview and milestone alerts', () => {
    expect(sql).toContain('eligible_four_plus_candidates');
    expect(sql).toContain('pending_request_count');
    expect(sql).toContain('active_referrals_with_txs');
  });
});
