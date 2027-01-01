/**
 * THE SIGN UP CARD SPEAKS THE UNIT THE ENTRY IS PRICED IN (2026-09-21).
 *
 * Every registration path funnels through one card, and none of its six
 * callers hands it the tournament's arena. So a Diamond bounty event offered a
 * "Chips" head, and - because `fn_player_spendable_balance` falls back to the
 * player's home chip club when the arena has no member row - it printed a chip
 * balance, gated Confirm on it and offered the chip cashier.
 *
 * The hook now reads the unit off the tournament's own arena, beside the
 * ticket lookup, and the card:
 *   - at a chip event, reads exactly as it did (head, balance, gate, note);
 *   - at a Diamond event, names the head in Diamonds and reads no chip wallet;
 *   - when the unit could not be read, shows its own unknown mark for the head,
 *     reads no wallet and prevents confirmation of an unspecified currency.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  emit: vi.fn(),
  findTicket: vi.fn(),
  navigate: vi.fn(),
  readBalance: vi.fn(),
  readUnit: vi.fn(),
  registerPlayer: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock('../../src/services/TournamentService', () => ({
  tournamentService: {
    findTournamentEntryTicket: mocks.findTicket,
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
  useToast: () => ({ error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() }),
}));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: mocks.emit } }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { from: vi.fn() } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: mocks.reportError }));

import { signUpDialog, SignUpHost } from '../../src/components/tournament/signUpDialog';
import { useTournamentRegistration } from '../../src/hooks/useTournamentRegistration';
import { CHIP_UNIT_CENTS, DIAMOND_UNIT_CENTS } from '../../server/src/tournament/tournamentUnit';

const bountyEvent = {
  id: 'tournament-1',
  name: 'Bounty Builder',
  buy_in_amount: 100,
  buy_in_fee: 10,
  bounty_amount: 5,
  start_time: '2030-01-01T20:00:00.000Z',
  status: 'REGISTERING',
  club_id: 'club-1',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findTicket.mockResolvedValue(null);
  mocks.readBalance.mockResolvedValue({ balance: 500, source: 'rpc' });
  mocks.registerPlayer.mockResolvedValue({ id: 'registration-1', table_id: 'table-1' });
});

afterEach(cleanup);

/** Open the card through the one path every surface uses, and return it. */
async function openCard(
  unit: number | null,
  event: typeof bountyEvent & { union_id?: string } = bountyEvent
) {
  mocks.readUnit.mockResolvedValue(unit);
  render(<SignUpHost />);
  const hook = renderHook(() => useTournamentRegistration());
  act(() => {
    void hook.result.current.register(event);
  });
  const dialog = await screen.findByRole('dialog');
  expect(mocks.readUnit).toHaveBeenCalledWith('tournament-1');
  return dialog;
}

const head = (dialog: HTMLElement) =>
  dialog.querySelector('.signup-value--bounty')?.textContent ?? null;

describe('the sign up card speaks the unit the entry is priced in', () => {
  it.each(['Sunrise Bounty (NLH)', 'Midnight Bounty (NLH)'])(
    'shows the approved exact entry and permits a 5.50 balance for %s',
    async (name) => {
      mocks.readBalance.mockResolvedValue({ balance: 5.5, source: 'rpc' });
      const dialog = await openCard(CHIP_UNIT_CENTS, {
        ...bountyEvent,
        name,
        buy_in_amount: 5,
        buy_in_fee: 0.5,
        bounty_amount: 2,
        club_id: 'member-club',
        union_id: 'fade0000-0000-0000-0000-000000000001',
      });
      expect(dialog.textContent).toContain('5.50 (5 + 0.50)');
      await waitFor(() => expect(mocks.readBalance).toHaveBeenCalled());
      expect(screen.getByRole('button', { name: 'Confirm' })).not.toBeDisabled();
      expect(mocks.registerPlayer).not.toHaveBeenCalled();
    }
  );

  it('a chip event reads exactly as before: head, balance and the chip wallet', async () => {
    const dialog = await openCard(CHIP_UNIT_CENTS);
    expect(head(dialog)).toBe('5 Chips');
    await waitFor(() =>
      expect(mocks.readBalance).toHaveBeenCalledWith('user-1', {
        clubId: 'club-1',
        tournamentId: 'tournament-1',
      })
    );
    await waitFor(() => expect(dialog.textContent).toContain('500 Chips'));
    expect(screen.getByText('Your Balance')).toBeInTheDocument();
  });

  it('a chip event that cannot afford the entry is still gated on the chip wallet', async () => {
    mocks.readBalance.mockResolvedValue({ balance: 50, source: 'rpc' });
    const dialog = await openCard(CHIP_UNIT_CENTS);
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        'Insufficient Balance. Please Add Chips Via Your Cashier.'
      )
    );
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
  });

  it('a Diamond event names the head in Diamonds and reads no chip wallet', async () => {
    mocks.readBalance.mockResolvedValue({ balance: 0, source: 'rpc' });
    const dialog = await openCard(DIAMOND_UNIT_CENTS);
    expect(head(dialog)).toBe('5 Diamonds');
    // Give a wallet read every chance to have started, then prove it did not.
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.readBalance).not.toHaveBeenCalled();
    expect(screen.queryByText('Your Balance')).toBeNull();
    expect(dialog.textContent).not.toMatch(/Chips/);
    expect(dialog.textContent).not.toContain('Insufficient Balance');
    // The Diamond door is the gate, and it answers in Diamonds.
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    expect(confirm).not.toBeDisabled();
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(mocks.registerPlayer).toHaveBeenCalledWith('tournament-1', 'user-1', 'Player', null, {
        buyInAmount: 100,
        buyInFee: 10,
        unitCents: DIAMOND_UNIT_CENTS,
        isLateRegistration: false,
      })
    );
  });

  it('states the loss of unregistration rights after play starts', async () => {
    const dialog = await openCard(CHIP_UNIT_CENTS, { ...bountyEvent, status: 'IN_PROGRESS' });
    expect(dialog).toHaveTextContent('Late Entries Cannot Be Unregistered');
    expect(dialog).not.toHaveTextContent('You Can Unregister');
  });

  it('an unread unit shows the unknown mark and refuses a wallet charge', async () => {
    const dialog = await openCard(null);
    expect(head(dialog)).toBe('--');
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.readBalance).not.toHaveBeenCalled();
    expect(dialog.textContent).not.toMatch(/Chips|Diamonds/);
    expect(screen.getByRole('alert')).toHaveTextContent('Entry Currency Unavailable');
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(mocks.registerPlayer).not.toHaveBeenCalled();
  });

  it('the unit is read beside the ticket lookup, never after the card is on screen', async () => {
    let resolveTicket!: (ticket: null) => void;
    mocks.findTicket.mockReturnValue(
      new Promise((resolve) => {
        resolveTicket = resolve;
      })
    );
    mocks.readUnit.mockResolvedValue(DIAMOND_UNIT_CENTS);
    render(<SignUpHost />);
    const hook = renderHook(() => useTournamentRegistration());
    act(() => {
      void hook.result.current.register(bountyEvent);
    });
    await waitFor(() => expect(mocks.readUnit).toHaveBeenCalledWith('tournament-1'));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => resolveTicket(null));
    const dialog = await screen.findByRole('dialog');
    expect(head(dialog)).toBe('5 Diamonds');
  });
});

describe('MTT confirmation isolation', () => {
  const request = {
    unitCents: CHIP_UNIT_CENTS,
    name: 'Nightly 35K',
    buyInAmount: 31.5,
    buyInFee: 3.5,
    userId: 'u1',
    clubId: 'club',
    tournamentId: 'night',
  };

  it.each([
    [50000, 'Nightly 50K'],
    [0, 'Nightly'],
  ] as const)(
    'uses the current guarantee %s in every confirmation label',
    async (guaranteed_prize, title) => {
      const event = {
        ...bountyEvent,
        name: 'Nightly 35K (NLH)',
        artworkTournament: {
          name: 'Nightly 35K (NLH)',
          guaranteed_prize,
          mtt_artwork: { includeGuarantee: true },
        },
      };
      const dialog = await openCard(CHIP_UNIT_CENTS, event);
      await waitFor(() => expect(dialog.querySelector('.mtt-scene--signup')).toBeTruthy(), {
        timeout: 8000,
      });
      expect(dialog.textContent).not.toContain('35K');
      expect(dialog.querySelector('.signup-value.sc-ink--silver')?.textContent).toBe(title);
      expect(dialog.textContent).toContain('110 (100 + 10)');
      expect(mocks.registerPlayer).not.toHaveBeenCalled();
    }
  );

  it('renders the selected art without changing the confirmed entry terms', async () => {
    const event = {
      ...bountyEvent,
      artworkTournament: {
        ...bountyEvent,
        mtt_artwork: { theme: 'major' },
        game_type: 'NLH',
      },
    };
    const dialog = await openCard(CHIP_UNIT_CENTS, event);
    await waitFor(
      () =>
        expect(dialog.querySelector('.mtt-scene--signup')).toHaveAttribute('data-theme', 'major'),
      { timeout: 8000 }
    );
    expect(dialog.textContent).toContain('110 (100 + 10)');
    expect(mocks.registerPlayer).not.toHaveBeenCalled();
  });

  it.each([{ buyInAmount: 0, buyInFee: 0 }, { tournamentTicketId: 'ticket' }])(
    'keeps no-debit entries available when the currency is unread (%j)',
    async (terms) => {
      render(<SignUpHost />);
      act(() => {
        void signUpDialog({ ...request, ...terms, unitCents: null });
      });
      expect(await screen.findByRole('button', { name: 'Confirm' })).not.toBeDisabled();
      expect(mocks.readBalance).not.toHaveBeenCalled();
    }
  );

  it('accepts Escape on the first commit of the card before passive effects', async () => {
    let sent = false;
    render(
      <Profiler
        id="buy-in"
        onRender={() => {
          if (sent || !document.querySelector('.signup-modal')) return;
          sent = true;
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        }}
      >
        <SignUpHost />
      </Profiler>
    );
    let decision!: Promise<boolean>;
    await act(async () => {
      decision = signUpDialog(request);
    });
    expect(sent).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    await expect(decision).resolves.toBe(false);
    expect(mocks.registerPlayer).not.toHaveBeenCalled();
  });

  it('preserves fractional wallet balances and projects exactly one debit', async () => {
    mocks.readBalance.mockResolvedValue({ balance: 45.75 });
    render(<SignUpHost />);
    act(() => {
      void signUpDialog(request);
    });
    expect(await screen.findByText('45.75 Chips')).toBeInTheDocument();
    expect(screen.getByText('10.75 Chips')).toBeInTheDocument();
    expect(screen.getByRole('dialog').textContent).toContain('35 (31.50 + 3.50)');
    expect(mocks.registerPlayer).not.toHaveBeenCalled();
  });

  it('declines a duplicate prompt for the same user/event, keeping the original decision', async () => {
    render(<SignUpHost />);
    let first!: Promise<boolean>, second!: Promise<boolean>;
    await act(async () => {
      first = signUpDialog(request);
      second = signUpDialog({ ...request, clubId: 'other-lobby' });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await Promise.all([first, second])).toEqual([true, false]);
  });

  it('drops an orphaned confirmation before a different lobby can submit it', async () => {
    mocks.readUnit.mockResolvedValue(CHIP_UNIT_CENTS);
    render(<SignUpHost />);
    const hook = renderHook(() => useTournamentRegistration());
    act(() => {
      void hook.result.current.register(bountyEvent);
    });
    await screen.findByRole('dialog');
    hook.unmount();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.registerPlayer).not.toHaveBeenCalled();
  });

  it('never shows a previous wallet when the next read is unavailable', async () => {
    mocks.readBalance
      .mockResolvedValueOnce({ balance: 100 })
      .mockResolvedValueOnce({ balance: null });
    render(<SignUpHost />);
    act(() => {
      void signUpDialog(request);
      void signUpDialog({ ...request, name: 'Sunday', tournamentId: 'sunday' });
    });
    await screen.findByText('65 Chips');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sign Up' }));
    await waitFor(() => expect(mocks.readBalance).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('After Entry')).toBeNull();
    expect(screen.queryByText('100 Chips')).toBeNull();
    expect(screen.getByRole('button', { name: 'Confirm' })).not.toBeDisabled();
  });
});
