import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { mockLimit, mockFrom, mockRpc, mockConfirmDialog, mockReportError } = vi.hoisted(() => {
  const mockLimit = vi.fn();
  const mockOrder = vi.fn(() => ({ limit: mockLimit }));
  const mockGte = vi.fn(() => ({ order: mockOrder }));
  const mockInType = vi.fn(() => ({ gte: mockGte }));
  const mockInTo = vi.fn(() => ({ in: mockInType }));
  const mockEqFrom = vi.fn(() => ({ in: mockInTo }));
  const mockEqClub = vi.fn(() => ({ eq: mockEqFrom }));
  const mockSelect = vi.fn(() => ({ eq: mockEqClub }));
  const mockFrom = vi.fn(() => ({ select: mockSelect }));
  const mockRpc = vi.fn();
  const mockConfirmDialog = vi.fn();
  const mockReportError = vi.fn();
  return { mockLimit, mockFrom, mockRpc, mockConfirmDialog, mockReportError };
});

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: mockFrom,
    rpc: mockRpc,
  },
}));

vi.mock('../../src/components/common/confirmDialog', () => ({
  confirmDialog: mockConfirmDialog,
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: mockReportError,
}));

import {
  DUPLICATE_SEND_WINDOW_MS,
  DUPLICATE_LOOKUP_TIMEOUT_MS,
  DUPLICATE_SEND_GUARD_ROLES,
  getRecentScopedMovementAgeMs,
  isDuplicateSendGuardRole,
  walletLabelForTransaction,
  formatAgoWithinWindow,
  formatDuplicateSendMessage,
  matchDuplicateSends,
  findRecentDuplicateCashierSends,
  confirmDuplicateCashierSend,
  recordRecentCashierSend,
  recordFailSafeMetric,
  readFailSafeMetrics,
  clearRecentCashierSendsForTest,
} from '../../src/services/cashierDuplicateSendGuard';

describe('cashierDuplicateSendGuard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearRecentCashierSendsForTest();
    // Default RPC mock to "not installed" (42883) so existing table-fallback tests stay deterministic.
    mockRpc.mockResolvedValue({ data: null, error: { code: '42883', message: 'not installed' } });
  });

  it('covers owner, co_owner, admin, super_agent, agent, and sub_agent but not player', () => {
    expect(DUPLICATE_SEND_GUARD_ROLES).toEqual([
      'owner',
      'co_owner',
      'admin',
      'super_agent',
      'agent',
      'sub_agent',
    ]);
    for (const role of DUPLICATE_SEND_GUARD_ROLES) {
      expect(isDuplicateSendGuardRole(role)).toBe(true);
    }
    expect(isDuplicateSendGuardRole('player')).toBe(false);
    expect(isDuplicateSendGuardRole('member')).toBe(false);
    // Omitted role defaults to protected so operator-only surfaces never skip.
    expect(isDuplicateSendGuardRole(undefined)).toBe(true);
    expect(isDuplicateSendGuardRole(null)).toBe(true);
  });

  it('resolves wallet labels across all destination wallets', () => {
    expect(walletLabelForTransaction('agent_wallet_send', { destination: 'player_wallet' })).toBe(
      'Player Wallet'
    );
    expect(walletLabelForTransaction('club_bank_send', { destination: 'agent_wallet' })).toBe(
      'Agent Wallet'
    );
    expect(
      walletLabelForTransaction('promo_wallet_send', { destination: 'cashier_promo_wallet' })
    ).toBe('Promo Wallet');
    expect(
      walletLabelForTransaction('club_promo_send', { destination: 'cashier_agent_wallet' })
    ).toBe('Agent Wallet');
    expect(walletLabelForTransaction('promo_wallet_send', null)).toBe('Promo Wallet');
    expect(walletLabelForTransaction('agent_wallet_self_stake', null)).toBe('Player Wallet');
  });

  it('formats elapsed times and single/batch confirmation messages clearly', () => {
    expect(formatAgoWithinWindow(25_000)).toBe('25 Sec Ago');
    expect(formatAgoWithinWindow(60_000)).toBe('1 Min Ago');
    expect(formatAgoWithinWindow(119_000)).toBe('1 Min Ago');
    expect(formatAgoWithinWindow(125_000)).toBe('2 Min Ago');

    const single = formatDuplicateSendMessage([
      {
        recipientId: 'player-1',
        recipientName: 'ChrisMorgan21',
        amount: 250,
        previousAmount: 250,
        walletLabel: 'Player Wallet',
        sentAtMs: 0,
        elapsedMs: 65_000,
        isSelfActor: true,
      },
    ]);
    expect(single).toBe(
      'Are You Sure You Want To Send 250 Chips Again To ChrisMorgan21? You Just Sent Them Chips 1 Min Ago To Player Wallet. Sent To The Wrong Wallet? Use Claim Back Within 10 Min.'
    );

    const multi = formatDuplicateSendMessage([
      {
        recipientId: 'p1',
        recipientName: 'ChrisMorgan21',
        amount: 250,
        previousAmount: 250,
        walletLabel: 'Agent Wallet',
        sentAtMs: 0,
        elapsedMs: 60_000,
        isSelfActor: true,
      },
      {
        recipientId: 'p2',
        recipientName: 'AceHigh',
        amount: 100.5,
        previousAmount: 100.5,
        walletLabel: 'Promo Wallet',
        sentAtMs: 0,
        elapsedMs: 120_000,
        isSelfActor: true,
      },
    ]);
    expect(multi).toContain('ChrisMorgan21 (250 Chips, 1 Min Ago To Agent Wallet)');
    expect(multi).toContain('AceHigh (100.50 Chips, 2 Min Ago To Promo Wallet)');
  });

  it('matches exact same amount to exact same player within 3 minutes regardless of wallet', () => {
    const now = Date.parse('2026-12-29T19:30:00.000Z');
    const oneMinAgo = new Date(now - 60_000).toISOString();
    const overThreeMinAgo = new Date(now - DUPLICATE_SEND_WINDOW_MS - 1_000).toISOString();

    const matches = matchDuplicateSends(
      [{ recipientId: 'chris-id', recipientName: 'ChrisMorgan21', amount: 250 }],
      [
        // Older than 3 minutes -> ignored
        {
          to_user_id: 'chris-id',
          amount: 250,
          transaction_type: 'club_bank_send',
          metadata: { destination: 'agent_wallet' },
          created_at: overThreeMinAgo,
        },
        // Different amount -> ignored
        {
          to_user_id: 'chris-id',
          amount: 250.01,
          transaction_type: 'agent_wallet_send',
          metadata: { destination: 'player_wallet' },
          created_at: oneMinAgo,
        },
        // Different player -> ignored
        {
          to_user_id: 'other-id',
          amount: 250,
          transaction_type: 'agent_wallet_send',
          metadata: { destination: 'player_wallet' },
          created_at: oneMinAgo,
        },
        // Exact same player + exact same amount + different wallet within 3 min -> MATCH
        {
          to_user_id: 'chris-id',
          amount: '250.00',
          transaction_type: 'promo_wallet_send',
          metadata: { destination: 'promo_wallet' },
          created_at: oneMinAgo,
        },
      ],
      now
    );

    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      recipientId: 'chris-id',
      recipientName: 'ChrisMorgan21',
      amount: 250,
      walletLabel: 'Promo Wallet',
      elapsedMs: 60_000,
    });
  });

  it('prompts confirmDialog when a duplicate exists and respects Cancel vs Send Anyway', async () => {
    const now = Date.now();
    mockLimit.mockResolvedValue({
      data: [
        {
          to_user_id: 'chris-id',
          amount: 250,
          transaction_type: 'agent_wallet_send',
          metadata: { destination: 'player_wallet' },
          created_at: new Date(now - 65_000).toISOString(),
        },
      ],
      error: null,
    });

    mockConfirmDialog.mockResolvedValueOnce(false);
    const cancelled = await confirmDuplicateCashierSend({
      clubId: 'club-1',
      senderId: 'owner-1',
      senderRole: 'owner',
      targets: [{ recipientId: 'chris-id', recipientName: 'ChrisMorgan21', amount: 250 }],
    });
    expect(cancelled).toBe(false);
    expect(mockConfirmDialog).toHaveBeenCalledTimes(1);
    expect(mockConfirmDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Duplicate Send Check',
        confirmText: 'Send Anyway',
        cancelText: 'Cancel',
        variant: 'danger',
        message: expect.stringContaining(
          'Are You Sure You Want To Send 250 Chips Again To ChrisMorgan21?'
        ),
      })
    );

    mockConfirmDialog.mockResolvedValueOnce(true);
    const confirmed = await confirmDuplicateCashierSend({
      clubId: 'club-1',
      senderId: 'owner-1',
      senderRole: 'sub_agent',
      targets: [{ recipientId: 'chris-id', recipientName: 'ChrisMorgan21', amount: 250 }],
    });
    expect(confirmed).toBe(true);
  });

  it('proceeds without popup when no duplicate send exists or sender is a plain player', async () => {
    mockLimit.mockResolvedValue({ data: [], error: null });

    const okNoDup = await confirmDuplicateCashierSend({
      clubId: 'club-1',
      senderId: 'agent-1',
      senderRole: 'agent',
      targets: [{ recipientId: 'chris-id', recipientName: 'ChrisMorgan21', amount: 250 }],
    });
    expect(okNoDup).toBe(true);
    expect(mockConfirmDialog).not.toHaveBeenCalled();

    const okPlayer = await confirmDuplicateCashierSend({
      clubId: 'club-1',
      senderId: 'player-1',
      senderRole: 'player',
      targets: [{ recipientId: 'chris-id', recipientName: 'ChrisMorgan21', amount: 250 }],
    });
    expect(okPlayer).toBe(true);
    expect(mockFrom).toHaveBeenCalledTimes(1);
  });

  it('catches rapid repeat sends via session cache even if the DB lookup errors', async () => {
    const now = Date.now();
    recordRecentCashierSend({
      clubId: 'club-1',
      senderId: 'admin-1',
      recipientId: 'chris-id',
      amount: 250,
      destination: 'agent_wallet',
      sentAtMs: now - 70_000,
    });
    mockLimit.mockResolvedValue({ data: null, error: { message: 'transient network error' } });

    const matches = await findRecentDuplicateCashierSends({
      clubId: 'club-1',
      senderId: 'admin-1',
      senderRole: 'admin',
      targets: [{ recipientId: 'chris-id', recipientName: 'ChrisMorgan21', amount: 250 }],
      now,
    });
    expect(matches).toHaveLength(1);
    expect(matches[0].walletLabel).toBe('Agent Wallet');
  });

  it('falls back to session cache if the DB duplicate lookup hangs past DUPLICATE_LOOKUP_TIMEOUT_MS', async () => {
    vi.useFakeTimers();
    try {
      const now = Date.now();
      recordRecentCashierSend({
        clubId: 'club-1',
        senderId: 'owner-1',
        recipientId: 'chris-id',
        amount: 250,
        destination: 'player_wallet',
        sentAtMs: now - 30_000,
      });
      // Simulate a stalled network request that never resolves.
      mockLimit.mockReturnValue(new Promise(() => {}));

      const promise = findRecentDuplicateCashierSends({
        clubId: 'club-1',
        senderId: 'owner-1',
        senderRole: 'owner',
        targets: [{ recipientId: 'chris-id', recipientName: 'ChrisMorgan21', amount: 250 }],
        now,
      });

      await vi.advanceTimersByTimeAsync(DUPLICATE_LOOKUP_TIMEOUT_MS + 50);
      const matches = await promise;
      expect(matches).toHaveLength(1);
      expect(matches[0].walletLabel).toBe('Player Wallet');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports elapsed ms for recent union sends via getRecentScopedMovementAgeMs', () => {
    const now = Date.now();
    recordRecentCashierSend({
      clubId: 'union-1',
      senderId: 'owner-1',
      recipientId: 'member-1',
      amount: 100,
      destination: 'player_wallet',
      direction: 'union_send',
      sentAtMs: now - 8_000,
    });
    expect(
      getRecentScopedMovementAgeMs({
        scopeId: 'union-1',
        senderId: 'owner-1',
        recipientId: 'member-1',
        amount: 100,
        direction: 'union_send',
        now,
      })
    ).toBe(8_000);
    expect(
      getRecentScopedMovementAgeMs({
        scopeId: 'union-1',
        senderId: 'owner-1',
        recipientId: 'member-1',
        amount: 100,
        direction: 'union_send',
        kind: 'chips',
        now,
      })
    ).toBe(8_000);
    // Cross-kind (promo vs chips) must not trigger the 20s chips suppression window.
    expect(
      getRecentScopedMovementAgeMs({
        scopeId: 'union-1',
        senderId: 'owner-1',
        recipientId: 'member-1',
        amount: 100,
        direction: 'union_send',
        kind: 'promo',
        now,
      })
    ).toBeNull();
    expect(
      getRecentScopedMovementAgeMs({
        scopeId: 'union-1',
        senderId: 'owner-1',
        recipientId: 'member-1',
        amount: 999,
        direction: 'union_send',
        now,
      })
    ).toBeNull();
  });

  it('preserves accumulated localStorage counts in readFailSafeMetrics() when incrementing in a new session', () => {
    localStorage.setItem(
      'smarter-poker:cashier-failsafe-metrics:v1',
      JSON.stringify({ duplicate_confirmed: 5 })
    );
    recordFailSafeMetric('duplicate_confirmed');
    expect(readFailSafeMetrics().duplicate_confirmed).toBeGreaterThanOrEqual(6);
  });

  it('reports non-missing-RPC lookup errors via reportError instead of swallowing them silently', async () => {
    const serverErr = { code: '50000', message: 'internal server error' };
    mockRpc.mockResolvedValueOnce({ data: null, error: serverErr });
    mockLimit.mockResolvedValueOnce({ data: [], error: null });

    await findRecentDuplicateCashierSends({
      clubId: 'club-1',
      senderId: 'owner-1',
      senderRole: 'owner',
      targets: [{ recipientId: 'chris-id', recipientName: 'ChrisMorgan21', amount: 250 }],
    });
    expect(mockReportError).toHaveBeenCalledWith(serverErr, 'cashierDuplicateSendGuard.rpc_lookup');
  });

  it('is wired into every cashier chip-send surface', () => {
    const surfaces = [
      'src/components/wallet/WalletCashierModal.tsx',
      'src/pages/CashierPage.tsx',
      'src/pages/CashierTradePage.tsx',
      'src/components/agent/ChipTransferModal.tsx',
      'src/components/agent/AgentPromoPanel.tsx',
      'src/pages/AgentDashboardPage.tsx',
      'src/pages/SuperAgentDashboard.tsx',
      'src/components/messenger/dock/MessengerChips.jsx',
    ];
    for (const relPath of surfaces) {
      const content = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      expect(content, `${relPath} must wire cashierDuplicateSendGuard`).toContain(
        'cashierDuplicateSendGuard'
      );
      expect(content, `${relPath} must record completed sends`).toContain(
        'recordRecentCashierSend'
      );
    }
  });
});
