/**
 * Real UI integration tests mounting <ConfirmHost /> alongside
 * cashierDuplicateSendGuard to verify the full end-to-end confirmation UX:
 *   - 3-second anti-accidental-click cooldown on "Send Anyway"
 *   - Cancel immediately enabled and focused
 *   - Batch "Skip Duplicates & Send Rest (N)" choice
 *   - Cross-operator + cross-club + server-anchored clock immunity
 *   - Rapid different-amount 60s nudge + fat-finger >=25% / >=10,000 check
 *   - Audit trail `[Duplicate Confirmed]` marker + anonymous telemetry counters
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ConfirmHost } from '../../src/components/common/confirmDialog';
import { confirmWindowIsHere } from '../helpers/confirmWindow';

const { mockRpc, mockFrom } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: mockRpc,
    from: mockFrom,
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

import {
  appendDuplicateConfirmedReason,
  clearRecentCashierSendsForTest,
  confirmDuplicateCashierBatchSend,
  confirmDuplicateCashierSend,
  confirmDuplicateScopedMovement,
  confirmLargeCashierSend,
  readFailSafeMetrics,
  recordRecentCashierSend,
} from '../../src/services/cashierDuplicateSendGuard';

describe('Cashier Duplicate Fail-Safe UI integration (<ConfirmHost />)', () => {
  beforeAll(confirmWindowIsHere, 30_000);

  beforeEach(() => {
    vi.clearAllMocks();
    clearRecentCashierSendsForTest();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('locks Send Anyway for 3 seconds, keeps Cancel active, and tracks cross-operator + server clock', async () => {
    // Even if browser clock is wrong, server seconds_ago=65 triggers the 1 Min Ago warning.
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          club_id: 'club-1',
          club_name: 'Kings Club',
          actor_user_id: 'co-owner-2',
          actor_name: 'CoOwnerDan',
          is_self_actor: false,
          target_user_id: 'chris-id',
          amount: 250,
          transaction_type: 'agent_wallet_send',
          destination_wallet: 'player_wallet',
          source_wallet: 'agent_wallet',
          created_at: '2020-01-01T00:00:00.000Z',
          seconds_ago: 65,
        },
      ],
      error: null,
    });

    render(<ConfirmHost />);

    let confirmedFlag = false;
    const promise = confirmDuplicateCashierSend({
      clubId: 'club-1',
      senderId: 'owner-1',
      senderRole: 'owner',
      onConfirmedDuplicate: () => {
        confirmedFlag = true;
      },
      targets: [
        {
          recipientId: 'chris-id',
          recipientName: 'ChrisMorgan21',
          amount: 250,
          targetWallet: 'agent_wallet',
          shortId: '1234',
          currentBalance: 500,
        },
      ],
    });

    await act(async () => {
      await Promise.resolve();
    });

    // Prompt names recipient identity, both wallets, cross-operator actor, and Claim Back hint.
    const msg = screen.getByText(/ChrisMorgan21 \(#1234, Bal 500\)/i);
    expect(msg.textContent).toContain('Agent Wallet');
    expect(msg.textContent).toContain('CoOwnerDan');
    expect(msg.textContent).toContain('1 Min Ago');
    expect(msg.textContent).toContain('Player Wallet');
    expect(msg.textContent).toContain('Use Claim Back Within 10 Min');

    // Confirm button starts locked with 3s cooldown; Cancel is immediately enabled.
    const confirmBtn3s = screen.getByRole('button', { name: /Send Anyway \(3s\)/i });
    expect(confirmBtn3s).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Cancel$/i })).toBeEnabled();

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });

    const confirmBtn = screen.getByRole('button', { name: /^Send Anyway$/i });
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);

    const allowed = await promise;
    expect(allowed).toBe(true);
    expect(confirmedFlag).toBe(true);
    expect(appendDuplicateConfirmedReason('Cashier Send', confirmedFlag)).toBe(
      'Cashier Send [Duplicate Confirmed]'
    );
    expect(readFailSafeMetrics()).toMatchObject({
      duplicate_send_shown: 1,
      duplicate_send_confirmed: 1,
    });
  });

  it('offers Skip Duplicates & Send Rest on mixed batch sends', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          club_id: 'club-1',
          club_name: 'Kings Club',
          actor_user_id: 'owner-1',
          actor_name: 'Owner',
          is_self_actor: true,
          target_user_id: 'chris-id',
          amount: 250,
          transaction_type: 'club_bank_send',
          destination_wallet: 'player_wallet',
          source_wallet: 'club_bank',
          created_at: new Date().toISOString(),
          seconds_ago: 45,
        },
      ],
      error: null,
    });

    render(<ConfirmHost />);

    const batchPromise = confirmDuplicateCashierBatchSend({
      clubId: 'club-1',
      senderId: 'owner-1',
      senderRole: 'owner',
      targets: [
        { recipientId: 'chris-id', recipientName: 'ChrisMorgan21', amount: 250 },
        { recipientId: 'ace-id', recipientName: 'AceHigh', amount: 250 },
        { recipientId: 'king-id', recipientName: 'KingFish', amount: 250 },
      ],
    });

    await act(async () => {
      await Promise.resolve();
    });

    const skipBtn = screen.getByRole('button', { name: /Skip Duplicates & Send Rest \(2\)/i });
    expect(skipBtn).toBeEnabled();
    fireEvent.click(skipBtn);

    const decision = await batchPromise;
    expect(decision.action).toBe('skip_duplicates');
    expect([...decision.duplicateIds]).toEqual(['chris-id']);
    expect(decision.confirmedDuplicate).toBe(false);
    expect(readFailSafeMetrics()).toMatchObject({
      duplicate_send_shown: 1,
      duplicate_send_skipped: 1,
    });
  });

  it('shows 1-tap rapid-send nudge for different amount within 60 seconds and supports fat-finger check', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          club_id: 'club-1',
          club_name: 'Kings Club',
          actor_user_id: 'agent-1',
          actor_name: 'AgentOne',
          is_self_actor: true,
          target_user_id: 'chris-id',
          amount: 100,
          transaction_type: 'agent_wallet_send',
          destination_wallet: 'player_wallet',
          source_wallet: 'agent_wallet',
          created_at: new Date().toISOString(),
          seconds_ago: 20,
        },
      ],
      error: null,
    });

    render(<ConfirmHost />);

    const rapidPromise = confirmDuplicateCashierSend({
      clubId: 'club-1',
      senderId: 'agent-1',
      senderRole: 'agent',
      checkRapidDifferentAmount: true,
      targets: [{ recipientId: 'chris-id', recipientName: 'ChrisMorgan21', amount: 250 }],
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText(/100 Chips 20 Sec Ago To Player Wallet/i)).toBeInTheDocument();
    const okBtn = screen.getByRole('button', { name: /^Confirm Send$/i });
    expect(okBtn).toBeEnabled(); // 1-tap, no 3s cooldown penalty on rapid different-amount nudge
    fireEvent.click(okBtn);
    expect(await rapidPromise).toBe(true);

    // Fat-finger large-send check (>= 25% of balance)
    const largePromise = confirmLargeCashierSend({
      amount: 500,
      availableBalance: 1000,
      recipientName: 'ChrisMorgan21',
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText(/50% Of Your Available 1,000 Balance/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    expect(await largePromise).toBe(false);
    expect(readFailSafeMetrics()).toMatchObject({
      rapid_send_shown: 1,
      rapid_send_confirmed: 1,
      fat_finger_shown: 1,
      fat_finger_cancelled: 1,
    });
  });

  it('catches duplicate union sends and tournament ticket issues within 3 minutes', async () => {
    const now = Date.now();
    recordRecentCashierSend({
      clubId: 'union-1',
      senderId: 'owner-1',
      recipientId: 'club-target-1',
      amount: 5000,
      destination: 'club_bank',
      direction: 'union_send',
      sentAtMs: now - 60_000,
    });

    render(<ConfirmHost />);

    const unionPromise = confirmDuplicateScopedMovement({
      scopeId: 'union-1',
      senderId: 'owner-1',
      recipientId: 'club-target-1',
      recipientName: 'Shark Club',
      amount: 5000,
      direction: 'union_send',
      walletLabel: 'Club Bank',
      now,
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText(/5,000 Chips Again To Shark Club/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
    expect(await unionPromise).toBe(false);
  });
});
