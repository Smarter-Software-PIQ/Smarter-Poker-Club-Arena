import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
  findTicket: vi.fn(),
  navigate: vi.fn(),
  readBalance: vi.fn(),
  readUnit: vi.fn(),
  registerPlayer: vi.fn(),
  reportError: vi.fn(),
  rpc: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
}));

vi.mock('../../src/services/TournamentService', () => ({
  tournamentService: {
    findTournamentEntryTicket: mocks.findTicket,
    /* The card now reads the entry's unit beside the ticket (2026-09-21).
       These are chip events; the Diamond and unread halves are in
       tests/unit/signUpCardSpeaksTheEntryUnit.test.tsx. */
    readTournamentUnitCents: mocks.readUnit,
    registerPlayer: mocks.registerPlayer,
  },
}));

vi.mock('../../src/context/InTabLobbyContext', () => ({
  useInTabLobby: () => null,
  useAppNavigate: () => mocks.navigate,
}));

vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: (selector: (state: unknown) => unknown) =>
    selector({ user: { id: 'user-1', username: 'Player' } }),
}));

vi.mock('../../src/services/WalletService', () => ({
  WalletService: { readPlayerBalance: mocks.readBalance },
}));

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({
    error: mocks.toastError,
    info: mocks.toastInfo,
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
  }),
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: mocks.emit },
}));

vi.mock('../../src/lib/supabase', () => ({ supabase: { from: vi.fn(), rpc: mocks.rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: mocks.reportError }));

import { SignUpHost } from '../../src/components/tournament/signUpDialog';
import { useTournamentRegistration } from '../../src/hooks/useTournamentRegistration';
import {
  resetTournamentStartHoldCacheForTests,
  useTournamentStartHold,
} from '../../src/hooks/useTournamentStartHold';

const tournament = {
  id: 'tournament-1',
  name: 'Sunday Major',
  buy_in_amount: 100,
  buy_in_fee: 10,
  start_time: '2030-01-01T20:00:00.000Z',
  status: 'REGISTERING',
  club_id: 'club-1',
};

describe('human tournament registration with entry-only tickets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetTournamentStartHoldCacheForTests();
    mocks.rpc.mockResolvedValue({ data: { blocked: false }, error: null });
    mocks.findTicket.mockResolvedValue(null);
    mocks.readUnit.mockResolvedValue(1);
    mocks.readBalance.mockResolvedValue({ balance: 500 });
    mocks.registerPlayer.mockResolvedValue({ id: 'registration-1', table_id: 'table-1' });
  });

  it('refreshes an already mounted hold on entry and opens confirmation after release', async () => {
    mocks.rpc.mockResolvedValue({ data: { blocked: true }, error: null });
    render(<SignUpHost />);
    const onHold = vi.fn();
    const hook = renderHook(() => ({
      registration: useTournamentRegistration(onHold),
      hold: useTournamentStartHold(),
    }));
    await waitFor(() => expect(hook.result.current.hold.blocked).toBe(true));
    await act(async () => hook.result.current.registration.register(tournament));
    expect(onHold).toHaveBeenCalledTimes(1);
    expect(mocks.findTicket).not.toHaveBeenCalled();

    mocks.rpc.mockResolvedValue({ data: { blocked: false }, error: null });
    let registration!: Promise<void>;
    act(() => {
      registration = hook.result.current.registration.register(tournament);
    });
    await screen.findByRole('dialog');
    expect(hook.result.current.hold.blocked).toBe(false);
    expect(onHold).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sign Up' }));
    await act(async () => registration);
    expect(mocks.registerPlayer).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'prints the real start condition and cancels without charging (whenFull=%s)',
    async (startsWhenFull) => {
      render(<SignUpHost />);
      const hook = renderHook(() => useTournamentRegistration());
      let registration!: Promise<void>;
      act(() => {
        registration = hook.result.current.register({ ...tournament, startsWhenFull });
      });
      await screen.findByRole('dialog');
      if (startsWhenFull) {
        expect(screen.getByText('When Full')).toBeInTheDocument();
        /* A starts-when-full Sit And Go is unregistered until it actually
           starts (2026-11-22, migration 20261122185915), so the note is true
           for it too. */
        expect(screen.getByText(/You Can Unregister Any Time/)).toBeInTheDocument();
      } else {
        expect(screen.queryByText('When Full')).not.toBeInTheDocument();
        expect(
          screen.getByText(
            new Date(tournament.start_time).toLocaleString('en-US', {
              month: '2-digit',
              day: '2-digit',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            })
          )
        ).toBeInTheDocument();
        expect(screen.getByText(/You Can Unregister Any Time/)).toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole('button', { name: 'Cancel Sign Up' }));
      await act(async () => {
        await registration;
      });
      expect(mocks.registerPlayer).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    }
  );

  it('shows the promo buy-in before charging the exact ticket, without a wallet charge', async () => {
    mocks.findTicket.mockResolvedValue({ id: 'promo', value: 110, promoChipBuyIn: true });
    render(<SignUpHost />);
    const hook = renderHook(() => useTournamentRegistration());
    let registration!: Promise<void>;
    act(() => {
      registration = hook.result.current.register(tournament);
    });
    expect(await screen.findByText('Promo Chip Buy-In')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await act(async () => registration);
    expect(mocks.readBalance).not.toHaveBeenCalled();
    expect(mocks.registerPlayer.mock.calls[0][3]).toBe('promo');
    expect(mocks.toastSuccess).toHaveBeenCalledWith(expect.stringContaining('Promo Chip Buy-In'));
  });

  it('waits for the selector, shows Tournament Ticket, and passes its exact id', async () => {
    let resolveTicket!: (ticket: { id: string; value: number }) => void;
    mocks.findTicket.mockReturnValue(
      new Promise((resolve) => {
        resolveTicket = resolve;
      })
    );
    render(<SignUpHost />);
    const hook = renderHook(() => useTournamentRegistration());

    let registration!: Promise<void>;
    act(() => {
      registration = hook.result.current.register(tournament);
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => {
      resolveTicket({ id: 'ticket-exact-1', value: 110 });
    });

    expect(await screen.findByText('Tournament Ticket')).toBeInTheDocument();
    // The console prints the row label without a colon: label left, value right.
    expect(screen.queryByText('Your Balance')).not.toBeInTheDocument();
    expect(mocks.readBalance).not.toHaveBeenCalled();
    expect(
      screen.getByText('You Can Unregister Any Time Before The Tournament Starts')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await act(async () => registration);

    expect(mocks.registerPlayer).toHaveBeenCalledWith(
      'tournament-1',
      'user-1',
      'Player',
      'ticket-exact-1',
      { buyInAmount: 100, buyInFee: 10, unitCents: 1, isLateRegistration: false }
    );
    expect(mocks.emit).not.toHaveBeenCalledWith('BALANCE_UPDATED', expect.anything());
    expect(mocks.navigate).toHaveBeenCalledWith('/table/table-1', {
      state: { tournamentSeat: { tournamentId: 'tournament-1', lobbyTabId: null } },
    });
  });

  it('fails closed before confirmation when the ticket selector errors', async () => {
    mocks.findTicket.mockRejectedValue(
      new Error('Could Not Check For A Tournament Ticket. No Chips Were Charged.')
    );
    render(<SignUpHost />);
    const hook = renderHook(() => useTournamentRegistration());

    await act(async () => {
      await hook.result.current.register(tournament);
    });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.registerPlayer).not.toHaveBeenCalled();
    expect(mocks.readBalance).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith(
      'Could Not Check For A Tournament Ticket. No Chips Were Charged.'
    );
  });

  it('keeps a no-ticket registration on the ordinary wallet path', async () => {
    render(<SignUpHost />);
    const hook = renderHook(() => useTournamentRegistration());

    let registration!: Promise<void>;
    act(() => {
      registration = hook.result.current.register(tournament);
    });

    expect(await screen.findByText('Entry Fee')).toBeInTheDocument();
    await waitFor(() =>
      expect(mocks.readBalance).toHaveBeenCalledWith('user-1', {
        clubId: 'club-1',
        tournamentId: 'tournament-1',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await act(async () => registration);

    expect(mocks.registerPlayer).toHaveBeenCalledWith('tournament-1', 'user-1', 'Player', null, {
      buyInAmount: 100,
      buyInFee: 10,
      unitCents: 1,
      isLateRegistration: false,
    });
    expect(mocks.emit).toHaveBeenCalledWith('BALANCE_UPDATED', {
      source: 'tournament_buy_in',
      userId: 'user-1',
      tournamentId: 'tournament-1',
    });
  });
});
