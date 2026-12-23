import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION_PATH =
  'supabase/migrations/20261219204119_freeroll_winnings_are_promo_chips_with_play_through.sql';
const WORKFLOW_PATH = '.github/workflows/promo-play-through.yml';

describe('freeroll winnings are tracked as promo chips with 2x profit / 4x principal play-through', () => {
  const sql = read(MIGRATION_PATH);

  it('defines the canonical freeroll predicate and hot-path safe grant recorder without fee-history scans', () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_ca_promo_is_freeroll_tournament(');
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant('
    );
    expect(sql).toContain('COALESCE(t.buy_in_amount, 0) <= 0');
    expect(sql).toContain('COALESCE(t.free_buy, false) = true');
    expect(sql).toContain("lower(COALESCE(t.tournament_type, '')) = 'freeroll'");

    const recorderBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(')[0];
    expect(recorderBody).not.toMatch(/fn_ca_promo_play_through_settle\s*\(/);
    expect(recorderBody).not.toMatch(/fn_ca_promo_play_through_record_grant\s*\(/);
    expect(recorderBody).not.toMatch(/fn_ca_promo_shared_fee_state/);
  });

  it('conserves physical wallet capacity by netting returned principal, profit, and integrity custody', () => {
    const recorderBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(')[0];
    expect(recorderBody).toContain('ca_promo_event_realization_receipts');
    expect(recorderBody).toContain('ca_promo_profit_event_winnings_receipts');
    expect(recorderBody).toContain('ca_promo_integrity_event_receipts');
    expect(recorderBody).toContain('ca_promo_profit_event_integrity_overlap_returns');
    expect(recorderBody).toContain('v_settings.multiplier');
    expect(recorderBody).toContain('v_settings.expiry_days');
  });

  it('skips creating 2x-only new_winnings on freeroll payouts so all net freeroll winnings become promo principal', () => {
    const profitBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_realize_event(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_realize_event(')[0];
    expect(profitBody).toContain('v_is_freeroll:=public.fn_ca_promo_is_freeroll_tournament(');
    expect(profitBody).toContain('IF p_source IS NOT NULL AND NOT v_is_freeroll THEN');
  });

  it('wires both tournament_prize/bounty wallet payouts and freeroll satellite non-wallet awards, excluding refunds', () => {
    const custodyBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_on_ledger()')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger()')[0];
    expect(custodyBody).toContain("IF NEW.category IN('tournament_prize','bounty')");
    expect(custodyBody).toContain('public.fn_ca_promo_record_freeroll_winnings_grant(');
    expect(custodyBody).toContain('20261119175941');
    expect(custodyBody).toContain('20261119175942');

    const nonwalletBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_nonwallet_entry()')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_nonwallet_entry()')[0];
    expect(nonwalletBody).toContain(
      'public.fn_ca_promo_is_freeroll_tournament(NEW.from_entity_id)'
    );
    expect(nonwalletBody).toContain(
      "COALESCE(NEW.metadata->>'kind','')<>'tournament_entry_ticket_return'"
    );
  });

  it('locks down SECURITY DEFINER ACLs and runs its native PG17 proof in the required promo workflow', () => {
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_promo_is_freeroll_tournament(uuid) FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(uuid, text, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;'
    );
    const workflow = read(WORKFLOW_PATH);
    expect(workflow).toContain('scripts/ci/test-freeroll-winnings-promo-chips.py');
  });
});
