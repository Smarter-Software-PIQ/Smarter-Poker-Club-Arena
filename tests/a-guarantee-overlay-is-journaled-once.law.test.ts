/**
 * LAW (2026-12-17): a guarantee overlay is journaled exactly once. The entry
 * close funds a short pool through fn_ca_apply_prize_guarantee_core, which
 * writes the one keyed leg 'tourney:<id>:guarantee_overlay' that
 * fn_apply_prize_guarantee proves. The bank debit inside
 * fn_apply_prize_guarantee_before_atomic_proof must therefore run with the
 * banks' autoledger stood down, or the debit is journaled twice and
 * fn_ca_balance_has_its_ledger_row refuses the whole close (found by the funded
 * multi-day settlement rehearsal: balance -460, ledger -920).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIG = join(__dirname, '..', 'supabase', 'migrations');
const file = readdirSync(MIG).find((name) => name.startsWith('20261217171731_'));
const FIX = readFileSync(join(MIG, file!), 'utf8');

describe('a guarantee overlay is journaled once', () => {
  it('stands both bank autoledgers down around the debit and restores them after it', () => {
    const open = FIX.indexOf("perform set_config('app.ledger_autoskip_clubs', '1', true);");
    const union = FIX.indexOf("perform set_config('app.ledger_autoskip_union_wallets', '1', true);");
    const debit = FIX.indexOf("if v_bank_type = 'union' then\n      update public.union_wallets", open);
    const close = FIX.indexOf("perform set_config('app.ledger_autoskip_clubs', '0', true);");
    const unionClose = FIX.indexOf("perform set_config('app.ledger_autoskip_union_wallets', '0', true);");
    expect(open).toBeGreaterThan(0);
    expect(union).toBeGreaterThan(open);
    expect(debit).toBeGreaterThan(union);
    expect(close).toBeGreaterThan(debit);
    expect(unionClose).toBeGreaterThan(close);
  });

  it('patches only the pinned production body and probes it before commit', () => {
    expect(FIX).toContain("'4fae411484fe9f2071947e0fe924ebb0'");
    expect(FIX).toMatch(/-- @probe-for: public\.fn_apply_prize_guarantee_before_atomic_proof/);
    expect(FIX).not.toMatch(/INSERT INTO public\.chip_ledger/i);
  });
});
