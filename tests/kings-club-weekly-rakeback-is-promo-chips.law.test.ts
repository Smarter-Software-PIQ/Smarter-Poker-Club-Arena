import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION_PATH =
  'supabase/migrations/20261227234200_kings_club_weekly_rakeback_is_promo_chips.sql';
const HARDENING_MIGRATION_PATH =
  'supabase/migrations/20261228140500_kings_club_rakeback_promo_hardening.sql';
const MANIFEST_PATH = 'scripts/ci/schema-manifest.d/kings-club-rakeback-promo-20261227.json';
const HARDENING_MANIFEST_PATH =
  'scripts/ci/schema-manifest.d/kings-club-rakeback-promo-hardening-20261228.json';
const PG_PROOF_PATH = 'scripts/ci/test-kings-club-rakeback-promo-chips.py';
const CI_WORKFLOW_PATH = '.github/workflows/ci.yml';
const RULES_PAGE_PATH = 'src/pages/legal/PromoChipRulesPage.tsx';

describe('Kings Club weekly and referral player rakeback is granted as promo chips', () => {
  const sql = read(MIGRATION_PATH);
  const hardeningSql = read(HARDENING_MIGRATION_PATH);

  it('scopes the weekly promo grant strictly to Kings Club club/KingFish weekly rakeback for human players', () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_rakeback_grant(');
    const body = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_rakeback_grant(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_record_rakeback_grant(')[0];

    expect(body).toContain('a41434bb-8d0c-400a-8f0d-e8b3d65afed4');
    expect(body).toContain('47965354-0e56-43ef-931c-ddaab82af765');
    expect(body).toContain("v_ledger.category <> 'rakeback'");
    expect(body).toContain("v_ledger.to_type <> 'player_wallet'");
    expect(body).toContain("v_ledger.from_type = 'club_treasury'");
    expect(body).toContain("v_ledger.from_type = 'agent_wallet'");
    expect(body).toContain('v_ledger.from_entity_id IN (v_club_owner_id, c_kingfish_id)');
    expect(body).toContain("'is_horse'");
    expect(body).toContain("m.role IN ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent')");
    expect(body).toContain("'weekly_rakeback:' || v_ledger.id::text");
    expect(body).toContain("'club_promo'");
    expect(body).toContain("'promo_wallet'");

    // Never scans fee history on the ledger hot path.
    expect(body).not.toMatch(/fn_ca_promo_play_through_settle\s*\(/);
    expect(body).not.toMatch(/fn_ca_promo_shared_fee_state/);
  });

  it('hooks fn_ca_promo_custody_on_ledger as independent IFs for weekly and referral rakeback', () => {
    const custodyBody = hardeningSql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_on_ledger()')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger()')[0];

    // Weekly rakeback hook
    expect(custodyBody).toContain('KINGS_CLUB_RAKEBACK_IS_PROMO_CHIPS_20261227');
    expect(custodyBody).toContain("IF NEW.to_type='player_wallet' AND NEW.category='rakeback'");
    expect(custodyBody).toContain("AND NEW.from_type IN('club_treasury','agent_wallet') THEN");
    expect(custodyBody).toContain(
      'public.fn_ca_promo_record_rakeback_grant(NEW.id,NEW.club_id,NEW.to_entity_id)'
    );

    // Referral & downline rakeback hook
    expect(custodyBody).toContain('KINGS_CLUB_RAKEBACK_HARDENING_20261228');
    expect(custodyBody).toContain("'club_referral_downline_rakeback'");
    expect(custodyBody).toContain("'club_referral_rake_manual_claim'");
    expect(custodyBody).toContain("'club_referral_rake_monday_auto'");
    expect(custodyBody).toContain(
      'public.fn_ca_promo_record_referral_rakeback_grant(NEW.id,NEW.club_id,NEW.to_entity_id)'
    );

    // Preserves all existing custody trigger guards.
    expect(custodyBody).toContain('smarter_private.agent_transferable');
    expect(custodyBody).toContain('fn_ca_promo_assert_entry_cap');
    expect(custodyBody).toContain('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219');
    expect(custodyBody).toContain('PROMO_HARDENING_20261221');
    expect(custodyBody).toContain('DEPOSIT_NOTICE_20261224');
  });

  it('hardens notice wording, sub-1-chip silence, zero-leak watchdog, and daily digest breakdown', () => {
    const refBody = hardeningSql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_referral_rakeback_grant(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_record_referral_rakeback_grant(')[0];
    expect(refBody).toContain('a41434bb-8d0c-400a-8f0d-e8b3d65afed4');
    expect(refBody).toContain("'referral_rakeback:' || v_ledger.id::text");
    expect(refBody).not.toMatch(/fn_ca_promo_play_through_settle\s*\(/);
    expect(refBody).not.toMatch(/fn_ca_promo_shared_fee_state/);

    const emitBody = hardeningSql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_notice(')[0];
    expect(emitBody).toContain("'Weekly Rakeback'");
    expect(emitBody).toContain("'Referral Rakeback'");

    const grantNoticeBody = hardeningSql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_grant_notice()')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_grant_notice()')[0];
    expect(grantNoticeBody).toContain('NEW.amount < 1');
    expect(grantNoticeBody).toContain("'weekly_rakeback:%'");
    expect(grantNoticeBody).toContain("'referral_rakeback:%'");

    const leakBody = hardeningSql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_untracked_leak_check(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_untracked_leak_check(')[0];
    expect(leakBody).toContain("'kings_club_weekly_rakeback'");
    expect(leakBody).toContain("'kings_club_referral_rakeback'");

    const digestBody = hardeningSql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_daily_digest(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_daily_digest(')[0];
    expect(digestBody).toContain("'rakeback_promo'");
    expect(digestBody).toContain('weekly_rakeback_given');
    expect(digestBody).toContain('referral_rakeback_given');
  });

  it('revokes EXECUTE from browser roles, registers manifests, updates rules FAQ, and wires PG17 CI proof', () => {
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_promo_record_rakeback_grant(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(hardeningSql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_promo_record_referral_rakeback_grant(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(JSON.parse(read(MANIFEST_PATH)).functions).toContain(
      'fn_ca_promo_record_rakeback_grant'
    );
    expect(JSON.parse(read(HARDENING_MANIFEST_PATH)).functions).toContain(
      'fn_ca_promo_record_referral_rakeback_grant'
    );
    expect(read(RULES_PAGE_PATH)).toContain('Are Kings Club Rakeback Chips Promo Chips?');
    expect(read(PG_PROOF_PATH)).toContain('kings_club_referral_rakeback');
    expect(read(CI_WORKFLOW_PATH)).toContain(PG_PROOF_PATH);
  });
});
