import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION_PATH =
  'supabase/migrations/20261227234200_kings_club_weekly_rakeback_is_promo_chips.sql';
const MANIFEST_PATH = 'scripts/ci/schema-manifest.d/kings-club-rakeback-promo-20261227.json';

describe('Kings Club weekly player rakeback is granted as promo chips', () => {
  const sql = read(MIGRATION_PATH);

  it('scopes the promo grant strictly to Kings Club club/KingFish weekly rakeback for human players', () => {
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

  it('hooks fn_ca_promo_custody_on_ledger as an independent IF so KingFish agent_wallet legs are never skipped', () => {
    const custodyBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_on_ledger()')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger()')[0];

    // Must be an independent IF after the IF/ELSIF chain, because
    // NEW.from_type = 'agent_wallet' enters the first IF branch.
    expect(custodyBody).toContain('KINGS_CLUB_RAKEBACK_IS_PROMO_CHIPS_20261227');
    expect(custodyBody).toContain("IF NEW.to_type='player_wallet' AND NEW.category='rakeback'");
    expect(custodyBody).toContain("AND NEW.from_type IN('club_treasury','agent_wallet') THEN");
    expect(custodyBody).toContain(
      'public.fn_ca_promo_record_rakeback_grant(NEW.id,NEW.club_id,NEW.to_entity_id)'
    );

    // Preserves all existing custody trigger guards.
    expect(custodyBody).toContain('smarter_private.agent_transferable');
    expect(custodyBody).toContain('fn_ca_promo_assert_entry_cap');
    expect(custodyBody).toContain('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219');
    expect(custodyBody).toContain('PROMO_HARDENING_20261221');
    expect(custodyBody).toContain('DEPOSIT_NOTICE_20261224');
  });

  it('revokes EXECUTE from all browser and service roles and registers the function in schema-manifest.d', () => {
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_promo_record_rakeback_grant(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger() FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(sql).toContain(
      '-- @replaces-md5: public.fn_ca_promo_custody_on_ledger()=20914d44849996187baef918d0378f3a'
    );
    const manifest = JSON.parse(read(MANIFEST_PATH));
    expect(manifest.functions).toContain('fn_ca_promo_record_rakeback_grant');
  });
});
