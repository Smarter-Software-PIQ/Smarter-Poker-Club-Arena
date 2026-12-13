import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { unionWalletIntentRpc } from '../helpers/unionWalletIntentRpc';

const UNION_ID = '20000000-0000-4000-8000-000000000001';
const durableIntents = unionWalletIntentRpc();
const api = vi.hoisted(() => ({
  rakeDetail: vi.fn(),
  bbjDetail: vi.fn(),
  bbjBackupTransfer: vi.fn(),
}));
vi.mock('../../src/services/UnionApiService', () => ({ default: api }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({
    user: { id: '10000000-0000-4000-8000-000000000001' },
    isHydrating: false,
  }),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: vi.fn((name: string, args: Record<string, unknown>) =>
      durableIntents.call(name, args, () => Promise.resolve({ data: null, error: null }))
    ),
  },
}));

import UnionTreasuryDetailModal from '../../src/components/union/UnionTreasuryDetailModal';

const rake = {
  balance: 2849954.4,
  updatedAt: null,
  windowDays: 30,
  ledger: {
    credits: 10239130.75,
    debits: 7389176.35,
    net: 2849954.4,
    rowsSeen: 3665989,
    asOf: '2026-10-17T03:55:00Z',
    lastVerifiedAt: null,
    throughDay: '2026-10-16',
  },
  drift: 0,
  byDay: [{ day: '2026-10-16', rake: 74000, players: 900, player_hands: 120000 }],
  byClub: [
    { club_id: 'c1', club_name: 'SHARK CLUB', rake: 50000, players: 500, player_hands: 80000 },
  ],
  transactions: [
    {
      id: 't1',
      direction: 'credit',
      amount: 1.5,
      tx_type: 'rake_credit',
      notes: null,
      created_at: '2026-10-17T03:50:00Z',
      clubs: { name: 'Club JAQK' },
    },
  ],
};

const bbj = {
  poolId: 'p',
  banks: { main: 50000, backup: 118742.29, promo: 10, total: 168752.29 },
  splitPct: { main: 30, backup: 70, promo: 0 },
  allocatedLifetime: 300000,
  updatedAt: null,
  creditedBy: [],
  byDay: [],
  transactions: [],
};

beforeEach(() => {
  durableIntents.clear();
  api.rakeDetail.mockReset().mockResolvedValue(rake);
  api.bbjDetail.mockReset().mockResolvedValue(bbj);
  api.bbjBackupTransfer.mockReset().mockResolvedValue({ message: 'Moved 100 To Main' });
});

describe('the union treasury opens on the Cashier desk (sweep 2026-10-17)', () => {
  it('portals a WalletDesk to the page body and prints the rake as desk rows', async () => {
    const { container } = render(
      <UnionTreasuryDetailModal isOpen onClose={() => {}} unionId={UNION_ID} mode="rake" />
    );
    const desk = await screen.findByRole('dialog', { name: 'Rake Treasury' });
    expect(desk.className).toContain('wdesk');
    expect(container.contains(desk)).toBe(false);
    expect(desk.parentElement).toBe(document.body);
    await within(desk).findByText('Ledger Credits');
    expect(within(desk).getByText('Wallet And Ledger Agree')).toBeTruthy();
    expect(within(desk).getByText('SHARK CLUB')).toBeTruthy();
    expect(within(desk).getByText('Rake Credit')).toBeTruthy();
  });

  it('moves backup through the dock and refuses more than backup holds', async () => {
    render(<UnionTreasuryDetailModal isOpen onClose={() => {}} unionId={UNION_ID} mode="backup" />);
    const desk = await screen.findByRole('dialog', { name: 'Backup Jackpot' });
    await within(desk).findByText('Move Money Out Of Backup');
    fireEvent.change(within(desk).getByLabelText('Amount To Move'), {
      target: { value: '999999' },
    });
    fireEvent.click(within(desk).getByRole('button', { name: 'Move Funds' }));
    expect(await within(desk).findByText(/Backup Holds Only/)).toBeTruthy();
    expect(api.bbjBackupTransfer).not.toHaveBeenCalled();
    fireEvent.click(within(desk).getByRole('button', { name: 'To Promo Fund' }));
    fireEvent.change(within(desk).getByLabelText('Amount To Move'), { target: { value: '100' } });
    fireEvent.click(within(desk).getByRole('button', { name: 'Move Funds' }));
    await waitFor(() =>
      expect(api.bbjBackupTransfer).toHaveBeenCalledWith(
        UNION_ID,
        100,
        'promo',
        undefined,
        expect.stringMatching(/^[0-9a-f-]{36}$/i)
      )
    );
  });

  it('prevents concurrent backup transfers on synchronous double-click and unlocks in finally', async () => {
    let resolveTransfer!: (value: { message: string }) => void;
    api.bbjBackupTransfer.mockImplementationOnce(
      () =>
        new Promise<{ message: string }>((resolve) => {
          resolveTransfer = resolve;
        })
    );
    const onClose = vi.fn();
    render(<UnionTreasuryDetailModal isOpen onClose={onClose} unionId={UNION_ID} mode="backup" />);
    const desk = await screen.findByRole('dialog', { name: 'Backup Jackpot' });
    await within(desk).findByText('Move Money Out Of Backup');
    fireEvent.change(within(desk).getByLabelText('Amount To Move'), { target: { value: '250' } });

    const moveBtn = within(desk).getByRole('button', { name: 'Move Funds' });
    // Fire two synchronous clicks before React re-renders disabled state.
    fireEvent.click(moveBtn);
    fireEvent.click(moveBtn);
    await waitFor(() => expect(api.bbjBackupTransfer).toHaveBeenCalledTimes(1));

    // Escape must not close the desk while the transfer is in flight.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    resolveTransfer({ message: 'Moved 250 To Main' });
    await waitFor(() => expect(api.bbjDetail).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(within(desk).getByLabelText('Amount To Move')).toHaveValue(null));

    // Lock is released in finally so a subsequent transfer can run (even after an error).
    api.bbjBackupTransfer.mockRejectedValueOnce(new Error('network blip'));
    fireEvent.change(within(desk).getByLabelText('Amount To Move'), { target: { value: '50' } });
    fireEvent.click(within(desk).getByRole('button', { name: 'Move Funds' }));
    await within(desk).findByText('network blip');

    api.bbjBackupTransfer.mockResolvedValueOnce({ message: 'Moved 50 To Main' });
    fireEvent.click(within(desk).getByRole('button', { name: 'Move Funds' }));
    await waitFor(() => expect(api.bbjBackupTransfer).toHaveBeenCalledTimes(3));
  });
});
