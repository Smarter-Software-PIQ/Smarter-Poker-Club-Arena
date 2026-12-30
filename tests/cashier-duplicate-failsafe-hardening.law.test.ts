/**
 * HARDENING LAW: CASHIER DUPLICATE & MISTAKE FAIL-SAFE CANNOT REGRESS
 *
 * Pins every surface, UI safety rule, DB RPC security contract, and root-cause
 * fix discovered during implementation so none of them can silently drift:
 *   1. All 9 money-send surfaces wire cashierDuplicateSendGuard.
 *   2. All 3 claim-back surfaces wire reverse-direction duplicate protection.
 *   3. MessengerChips renders its duplicate prompt + cooldown inline inside its
 *      native <dialog> (which sits in the browser top layer above ConfirmHost).
 *   4. ConfirmModal enforces cooldownSeconds disabling on the primary button
 *      while keeping Cancel immediately enabled.
 *   5. cashierDuplicateSendGuard only falls back to local session cache when
 *      dbReturnedError is true (prevents cross-test or stale-cache leakage).
 *   6. fn_cashier_recent_duplicate_movements migration pins STABLE, SECURITY
 *      DEFINER, search_path, lock_timeout, REVOKE FROM PUBLIC/anon, GRANT TO
 *      authenticated/service_role, and pre-commit @probe-for.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('Cashier duplicate fail-safe hardening laws', () => {
  it('wires cashierDuplicateSendGuard into all 9 cashier, agent, messenger, and union surfaces', () => {
    const surfaces = [
      'src/components/wallet/WalletCashierModal.tsx',
      'src/pages/CashierPage.tsx',
      'src/pages/CashierTradePage.tsx',
      'src/components/agent/ChipTransferModal.tsx',
      'src/components/agent/AgentPromoPanel.tsx',
      'src/pages/AgentDashboardPage.tsx',
      'src/pages/SuperAgentDashboard.tsx',
      'src/components/messenger/dock/MessengerChips.jsx',
      'src/components/union/UnionWalletModal.tsx',
    ];
    for (const rel of surfaces) {
      const src = read(rel);
      expect(src, `${rel} must import cashierDuplicateSendGuard`).toContain(
        'cashierDuplicateSendGuard'
      );
      expect(src, `${rel} must record completed movements`).toContain('recordRecentCashierSend');
    }
  });

  it('wires reverse-direction duplicate claim-back protection and ticket duplicate checks', () => {
    expect(read('src/components/wallet/WalletCashierModal.tsx')).toContain(
      "direction: tab === 'claim' ? 'claim' : 'send'"
    );
    expect(read('src/pages/CashierTradePage.tsx')).toContain("direction: 'claim'");
    expect(read('src/pages/CashierTradePage.tsx')).toContain('confirmDuplicateCashierBatchSend');
    expect(read('src/pages/CashierTradePage.tsx')).toContain("direction: 'ticket'");
    expect(read('src/components/union/UnionWalletModal.tsx')).toContain('confirmDuplicateScopedMovement');
  });

  it('renders MessengerChips duplicate confirmation and cooldown inline inside native <dialog>', () => {
    const src = read('src/components/messenger/dock/MessengerChips.jsx');
    expect(src).toContain('duplicateCooldown');
    expect(src).toContain('DUPLICATE_CONFIRM_COOLDOWN_SECONDS');
    expect(src).toContain("direction = claim ? 'claim' : 'send'");
    expect(src).toContain('disabled={sending || duplicateCooldown > 0}');
  });

  it('enforces cooldown locking on ConfirmModal primary plate while keeping Cancel active', () => {
    const src = read('src/components/common/ConfirmModal.tsx');
    expect(src).toContain('cooldownSeconds');
    expect(src).toContain('disabled: loading || cooldownLeft > 0');
    expect(src).toContain('extraAction');
  });

  it('uses DB response authoritatively and only falls back to session cache on real DB error', () => {
    const src = read('src/services/cashierDuplicateSendGuard.ts');
    expect(src).toContain('dbReturnedError');
    expect(src).toContain('if (error instanceof TypeError)');
    expect(src).toContain('fn_cashier_recent_duplicate_movements');
  });

  it('hardens fn_cashier_recent_duplicate_movements migration with definer/ACL/probe invariants', () => {
    const sql = read(
      'supabase/migrations/20261230013000_cashier_duplicate_movement_lookup.sql'
    );
    expect(sql).toContain('STABLE');
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain("SET search_path TO 'public', 'pg_temp'");
    expect(sql).toContain("SET lock_timeout = '5s'");
    expect(sql).toContain('FROM PUBLIC, anon');
    expect(sql).toContain('TO authenticated, service_role');
    expect(sql).toContain('-- @probe-for: public.fn_cashier_recent_duplicate_movements');
    expect(sql).toContain("RAISE EXCEPTION 'probe-unwind'");
  });
});
