/** A promo cashout says who decides it and when it pays before anyone taps. */
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ read: vi.fn(), run: vi.fn() }));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'cashier-a' } }),
}));
vi.mock('../../src/services/CashoutService', () => ({
  captureCashoutAccountGuard: () => () => true,
  cashoutService: { getAgentPendingCashouts: (...args: unknown[]) => state.read(...args) },
}));
vi.mock('../../src/services/CashoutOperation', () => ({
  prepareCashoutOperation: async (intent: unknown) => intent,
  captureCashoutStart: (intent: unknown) => intent,
  assertCashoutStartCurrent: () => undefined,
  captureCashoutReceiptCheck: (original: unknown) => original,
  recoverCashoutOperation: async () => ({ found: false }),
  runCashoutOperation: (intent: unknown) => state.run(intent),
}));
vi.mock('../../src/utils/clubIdResolver', () => ({ resolveClubUUID: async (id: string) => id }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: () => () => {},
    subscribeDebounced: () => () => {},
    removeRegisteredChannel: vi.fn(),
    getOrCreateChannel: () => {
      const c = { on: () => c, subscribe: vi.fn() };
      return c;
    },
  },
}));
import AgentCashoutPanel from '../../src/components/agent/AgentCashoutPanel';
import { readPendingCashoutGates } from '../../src/services/CashoutGateService';

const row = () => ({
  id: 'request-a',
  playerId: 'player-a',
  agentId: 'cashier-a',
  clubId: 'club-a',
  amount: 12.34,
  status: 'pending' as const,
  canDecide: true,
  canEscalate: false,
  isEscalated: false,
  playerName: 'request-a',
  createdAt: '2026-12-24T00:00:00Z',
});
beforeEach(() => {
  state.read.mockReset();
  state.run.mockReset().mockResolvedValue({ status: 'rejected' });
});
afterEach(cleanup);
async function readyApprove() {
  const button = await screen.findByRole('button', { name: 'Approve Cashout' });
  await waitFor(() => expect(button).not.toBeDisabled());
}

it('tells an agent a promo cashout needs the owner, and when it pays, before any tap', async () => {
  state.read.mockResolvedValue([
    { ...row(), isPromoOnly: true, canDecide: false, payoutOpensAt: '2099-01-15T06:00:00Z' },
  ]);
  render(<AgentCashoutPanel clubId="club-a" />);
  const note = await screen.findByTestId('acp-owner-gate-request-a');
  expect(note).toHaveTextContent('Owner Approval Required');
  expect(note).toHaveTextContent('Payout Opens January 15');
  expect(screen.queryByRole('button', { name: 'Approve Cashout' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  expect(screen.queryByText(/Into Your Agent Wallet/)).toBeNull();
});

it('falls back to the 15th when the server sends no payout date', async () => {
  state.read.mockResolvedValue([{ ...row(), isPromoOnly: true, canDecide: false }]);
  render(<AgentCashoutPanel clubId="club-a" />);
  expect(await screen.findByTestId('acp-owner-gate-request-a')).toHaveTextContent(
    'Pays 15th Of Month'
  );
});

it('lets the owner decline before the payout date but not approve', async () => {
  state.read.mockResolvedValue([
    { ...row(), isPromoOnly: true, canDecide: true, payoutOpensAt: '2099-01-15T06:00:00Z' },
  ]);
  render(<AgentCashoutPanel clubId="club-a" />);
  expect(await screen.findByTestId('acp-owner-gate-request-a')).toHaveTextContent(
    'Payout Opens January 15'
  );
  expect(screen.queryByRole('button', { name: 'Approve Cashout' })).toBeNull();
  const reject = screen.getByRole('button', { name: 'Reject' });
  await waitFor(() => expect(reject).not.toBeDisabled());
  fireEvent.click(reject);
  await waitFor(() => expect(state.run).toHaveBeenCalledTimes(1));
  expect(state.run.mock.calls[0][0]).toMatchObject({ kind: 'cashout_decline' });
});

it('is not late before its payout date, and an ordinary request still is', async () => {
  const old = '2020-01-01T00:00:00Z';
  state.read.mockResolvedValue([
    { ...row(), createdAt: old, isPromoOnly: true, payoutOpensAt: '2099-01-15T06:00:00Z' },
    { ...row(), id: 'request-b', playerName: 'request-b', createdAt: old },
  ]);
  render(<AgentCashoutPanel clubId="club-a" />);
  expect(await screen.findByTestId('acp-sla-badge-request-b')).toHaveTextContent('Waiting Over');
  expect(screen.queryByTestId('acp-sla-badge-request-a')).toBeNull();
  expect(screen.queryByTestId('acp-rescue-escalate-request-a')).toBeNull();
});

it('gives the owner Approve once the payout date has come', async () => {
  state.read.mockResolvedValue([
    { ...row(), isPromoOnly: true, canDecide: true, payoutOpensAt: '2020-01-15T06:00:00Z' },
  ]);
  render(<AgentCashoutPanel clubId="club-a" />);
  await readyApprove();
  expect(screen.queryByTestId('acp-owner-gate-request-a')).toBeNull();
});

it('treats a payout date as the marker of a promo cashout, whoever deposited', async () => {
  state.read.mockResolvedValue([
    { ...row(), isPromoOnly: false, canDecide: false, payoutOpensAt: '2099-01-15T06:00:00Z' },
  ]);
  render(<AgentCashoutPanel clubId="club-a" />);
  const note = await screen.findByTestId('acp-owner-gate-request-a');
  expect(note).toHaveTextContent('Owner Approval Required');
  expect(screen.queryByText(/0 Deposits/)).toBeNull();
});

it('the dashboard reads who decides from the same verified queue, and an unreadable queue is no answer', async () => {
  state.read.mockResolvedValueOnce([
    { ...row(), isPromoOnly: true, canDecide: false, payoutOpensAt: '2099-01-15T06:00:00Z' },
  ]);
  expect(await readPendingCashoutGates('cashier-a', 'club-a')).toEqual({
    'request-a': { isPromoOnly: true, canDecide: false, payoutOpensAt: '2099-01-15T06:00:00Z' },
  });
  expect(state.read).toHaveBeenCalledWith('cashier-a', 'club-a');
  state.read.mockRejectedValueOnce(new Error('Failed To Load'));
  expect(await readPendingCashoutGates('cashier-a', 'club-a')).toEqual({});
});

it('the agent cashout screens wear no yellow', () => {
  for (const file of [
    'src/pages/AgentDashboardPage.css',
    'src/components/agent/AgentCashoutPanel.tsx',
    'src/components/agent/AgentCashoutPanel.css',
    'src/components/agent/AgentCashoutArena.css',
  ])
    expect(readFileSync(file, 'utf8'), file).not.toMatch(/#ffd700|#fbbf24|#f59e0b|245, 158, 11/i);
});
