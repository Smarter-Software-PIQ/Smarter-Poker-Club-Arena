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
 *   6. fn_duplicate_movement_guard_lookup migration pins STABLE, SECURITY
 *      DEFINER, search_path, lock_timeout, REVOKE FROM PUBLIC/anon, GRANT TO
 *      authenticated/service_role, and pre-commit @probe-for.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('Cashier duplicate fail-safe hardening laws', () => {
  it('wires cashierDuplicateSendGuard into all 10 cashier, agent, messenger, and union surfaces', () => {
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
      'src/pages/UnionDashboardPage.tsx',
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
    expect(read('src/components/union/UnionWalletModal.tsx')).toContain(
      'confirmDuplicateScopedMovement'
    );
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
    expect(src).toContain('fn_duplicate_movement_guard_lookup');
  });

  it('hardens fn_duplicate_movement_guard_lookup migration with definer/ACL/probe invariants', () => {
    const sql = read('supabase/migrations/20261230013000_cashier_duplicate_movement_lookup.sql');
    expect(sql).toContain('STABLE');
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain("SET search_path TO 'public', 'pg_temp'");
    expect(sql).toContain("SET lock_timeout = '5s'");
    expect(sql).toContain('FROM PUBLIC, anon');
    expect(sql).toContain('TO authenticated, service_role');
    expect(sql).toContain('-- @probe-for: public.fn_duplicate_movement_guard_lookup');
    expect(sql).toContain("RAISE EXCEPTION 'probe-unwind'");
  });

  it('resets completed selection/search on every CashierTradePage completion path and avoids silent refresh locks', () => {
    const src = read('src/pages/CashierTradePage.tsx');
    expect(src).toContain('const resetCompletedTransfer =');
    expect(src).toContain('const resetCompletedClaim =');
    // Claim Back (both 10-minute reversal and management/owner claim) must clear selection/search.
    expect(src.match(/resetCompletedClaim\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
    // Send Out, Send To Self, and Diamond transfer must clear selection/search.
    expect(src.match(/resetCompletedTransfer\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    // Silent post-transaction refreshes commit orderedRoster atomically with downline.
    expect(src).toContain('setOrderedRoster(nextDownline)');
    // Self-emitted post-transaction BALANCE_UPDATED events are coalesced.
    expect(src).toContain("moved?.source === 'cashier_trade'");
    expect(src).toContain("moved?.source === 'cashier_trade_bank_claim'");
    // Pre-RPC blocks emit anonymous telemetry.
    expect(src).toContain('recordCashierBlockedSubmit(');
  });

  it('keeps ConfirmModal strictly above every Cashier, Wallet, Agent, and Union modal overlay', () => {
    const maxZ = (rel: string) => {
      const css = read(rel);
      const values = [...css.matchAll(/z-index:\s*(\d+)/g)].map((m) => Number(m[1]));
      return values.length ? Math.max(...values) : 0;
    };
    const confirmZ = maxZ('src/components/common/ConfirmModal.css');
    expect(confirmZ).toBeGreaterThan(maxZ('src/pages/CashierTradePage.module.css'));
    expect(confirmZ).toBeGreaterThan(maxZ('src/components/wallet/WalletCashierModal.css'));
    expect(confirmZ).toBeGreaterThan(maxZ('src/components/wallet/DiamondWalletModal.css'));
    expect(confirmZ).toBeGreaterThan(maxZ('src/components/wallet/WalletDesk.css'));
    expect(confirmZ).toBeGreaterThan(maxZ('src/components/agent/ChipTransferModal.css'));
    expect(confirmZ).toBeGreaterThan(maxZ('src/components/union/UnionWalletModal.css'));
  });

  it('hardens ConfirmModal and ConfirmHost against frame-0 cooldown bypass, Escape leaks, scroll clobber, and unmount hangs', () => {
    const modalSrc = read('src/components/common/ConfirmModal.tsx');
    expect(modalSrc).toContain('isOpen && cooldownSeconds > 0 ? Math.ceil(cooldownSeconds) : 0');
    expect(modalSrc).toContain('e.stopImmediatePropagation()');
    expect(modalSrc).toContain('{ capture: true }');
    expect(modalSrc).toContain('const prevOverflow = document.body.style.overflow');
    expect(modalSrc).toContain('document.body.style.overflow = prevOverflow');

    const hostSrc = read('src/components/common/confirmDialog.tsx');
    // Drawn only while a question is open, and a new window for each one.
    expect(hostSrc).toContain('key={current.id}');
    expect(hostSrc).toMatch(/if \(!current\) \{[^}]*return null;/);
    expect(hostSrc).toContain("req.resolve('cancel')");
  });

  it('pins audited Cashier, Union, Wallet, and Agent regression invariants across all secondary surfaces', () => {
    const unionModalSrc = read('src/components/union/UnionWalletModal.tsx');
    // Both club clawbacks and union owner claims must record union_pull.
    expect(unionModalSrc.match(/direction:\s*'union_pull'/g)?.length ?? 0).toBeGreaterThanOrEqual(
      2
    );
    // 20s member-send pre-check must scope by kind (chips vs promo).
    expect(unionModalSrc).toMatch(/getRecentScopedMovementAgeMs\(\{[\s\S]*?kind,/);

    const tradeSrc = read('src/pages/CashierTradePage.tsx');
    expect(tradeSrc).toContain('const validWallets = recipientSendWallets(target.role)');
    expect(tradeSrc).toContain("const activeEntityType = currentClub?.entityType ?? 'club'");
    expect(tradeSrc).toContain('!isOnline || claimingId !== null || cashierAuthorityBlocked');

    const walletModalSrc = read('src/components/wallet/WalletCashierModal.tsx');
    expect(walletModalSrc).toContain("(tab !== 'claim' || Boolean(effectiveClaimReturn))");

    const diamondSrc = read('src/components/wallet/DiamondWalletTransfer.tsx');
    expect(diamondSrc).toContain('Boolean(request) || recoveryError.current || initiallyOpen');

    const cashierPageSrc = read('src/pages/CashierPage.tsx');
    expect(cashierPageSrc).toContain('closeFailedWalletSend(operation, distError.code)');

    const superAgentSrc = read('src/pages/SuperAgentDashboard.tsx');
    expect(superAgentSrc).toContain('parseTradeAmount(transferAmount)');
    expect(superAgentSrc).toContain("safeErrorMessage(error, 'Transfer failed')");

    const agentMgmtSrc = read('src/pages/AgentManagementPage.tsx');
    expect(agentMgmtSrc).toContain('disabled={Boolean(clawbackProcessing)}');
  });

  it('bounds duplicate lookup RPCs with a timeout and removes legacy CashierPage cross-recipient cooldowns', () => {
    const guardSrc = read('src/services/cashierDuplicateSendGuard.ts');
    expect(guardSrc).toContain('DUPLICATE_LOOKUP_TIMEOUT_MS');
    expect(guardSrc).toContain('withLookupTimeout');
    expect(guardSrc).toContain('getRecentScopedMovementAgeMs');

    const cashierPageSrc = read('src/pages/CashierPage.tsx');
    expect(cashierPageSrc).not.toContain('RATE_LIMIT_MS');
    expect(cashierPageSrc).not.toContain('DISTRIBUTE_RATE_LIMIT_MS');
    expect(cashierPageSrc).not.toContain('startCooldown');

    const unionModalSrc = read('src/components/union/UnionWalletModal.tsx');
    expect(unionModalSrc).toContain('getRecentScopedMovementAgeMs');
  });
});
