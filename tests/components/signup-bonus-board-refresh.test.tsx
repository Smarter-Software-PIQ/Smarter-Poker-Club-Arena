import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { masterBus } from '../../src/core/MasterBus';
import BankrollChallengePage from '../../src/pages/BankrollChallengePage';

const { rpc, getSession, reportDeviceSighting } = vi.hoisted(() => ({
  rpc: vi.fn(),
  getSession: vi.fn(),
  reportDeviceSighting: vi.fn(),
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc, auth: { getSession } } }));
vi.mock('../../src/lib/deviceSighting', () => ({ reportDeviceSighting }));
vi.mock('../../src/components/lobby/ArenaWorkspaceHeader', () => ({ default: () => null }));

beforeEach(() => {
  rpc.mockReset();
  reportDeviceSighting.mockReset().mockResolvedValue(undefined);
  getSession.mockReset().mockResolvedValue({ data: { session: { user: { id: 'owner' } } } });
});

it('shows the rules and sign-in prompt without requesting private progress for a guest', async () => {
  getSession.mockResolvedValue({ data: { session: null } });
  render(<BankrollChallengePage />);
  expect(await screen.findByText('Sign In To See Your Progress')).toBeTruthy();
  expect(screen.getByText('New Players Only')).toBeTruthy();
  expect(rpc).not.toHaveBeenCalled();
});

it('reports a signed-in progress failure and lets the player retry', async () => {
  rpc
    .mockResolvedValueOnce({ data: null, error: { message: 'temporarily unavailable' } })
    .mockResolvedValueOnce({ data: { signed_in: true, enrolled: false } })
    .mockResolvedValueOnce({ data: { mode: 'blocked', message: 'Check eligibility' } })
    .mockResolvedValueOnce({ data: { allowed: false } });
  render(<BankrollChallengePage />);
  expect(await screen.findByText('Your Challenge Could Not Be Read')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
  expect(await screen.findByText('You Are Not In The Challenge Yet')).toBeTruthy();
});

it('distinguishes a failed session lookup from a signed-out visitor', async () => {
  getSession.mockResolvedValue({
    data: { session: null },
    error: { message: 'session read failed' },
  });
  render(<BankrollChallengePage />);
  expect(await screen.findByText('Your Challenge Could Not Be Read')).toBeTruthy();
  expect(screen.queryByText('Sign In To See Your Progress')).toBeNull();
  expect(rpc).not.toHaveBeenCalled();
});

it('an older owner-board reply cannot restore the review controls after access was revoked', async () => {
  const board = {
    allowed: true,
    can_review: true,
    totals: {
      signups: 2,
      verified: 2,
      paid: 0,
      active: 0,
      completed: 0,
      ended: {},
      signup_bonus_chips_paid: 0,
      challenge_bonus_chips_paid: 0,
      union_promo_wallet: 100,
    },
    signups: ['first', 'second'].map((name) => ({
      user_id: name,
      username: name,
      law: 'open_signup',
      bonus: 'existing_player',
      existing_reason: 'older_account_on_this_device',
      signed_up_at: '2026-12-04T12:00:00Z',
    })),
  };
  let finishOlderRead: (value: unknown) => void = () => {};
  const olderRead = new Promise((resolve) => {
    finishOlderRead = resolve;
  });
  const getBoard = vi
    .fn()
    .mockResolvedValueOnce({ data: board })
    .mockReturnValueOnce(olderRead)
    .mockResolvedValueOnce({ data: { allowed: false } });
  rpc.mockImplementation(async (name: string) => {
    if (name === 'fn_bankroll_challenge_entry')
      return { data: { mode: 'blocked', message: 'Check eligibility' } };
    if (name === 'fn_bankroll_challenge_board') return getBoard();
    if (name === 'fn_bankroll_challenge_my_status')
      return { data: { signed_in: true, enrolled: false } };
    if (name === 'fn_bankroll_challenge_review')
      return { data: { success: true, status: 'denied' } };
    throw new Error('Unexpected RPC');
  });

  render(<BankrollChallengePage />);
  for (const [index, name] of ['first', 'second'].entries()) {
    const row = within((await screen.findByText(name)).closest('li')!);
    fireEvent.click(row.getByRole('button', { name: 'Deny' }));
    fireEvent.click(row.getByRole('button', { name: 'Confirm Deny' }));
    await waitFor(() => expect(getBoard).toHaveBeenCalledTimes(index + 2));
  }
  await waitFor(() => expect(screen.queryByRole('heading', { name: /Monitoring/ })).toBeNull());
  await act(async () => {
    finishOlderRead({ data: board });
    await olderRead;
  });
  expect(screen.queryByRole('button', { name: 'Approve And Pay 25 Chips' })).toBeNull();
  expect(screen.getByText('You Are Not In The Challenge Yet')).toBeTruthy();
});

it('tracks only wallet chips against the player’s actual target and supports section jumps', async () => {
  rpc
    .mockResolvedValueOnce({
      data: {
        signed_in: true,
        enrolled: true,
        status: 'active',
        wallet_balance: 184.5,
        on_table: 300,
        target_amount: 1500,
      },
    })
    .mockResolvedValueOnce({ data: { allowed: false } });
  render(<BankrollChallengePage />);
  const meter = (await screen.findByRole('progressbar', {
    name: 'Wallet Balance Toward Target',
  })) as HTMLProgressElement;
  expect(meter.max).toBe(1500);
  expect(meter.value).toBe(184.5);
  for (const [label, id] of [
    ['Signup', 'kingfish-signup-rules'],
    ['Rules', 'bankroll-challenge-rules'],
    ['Progress', 'bankroll-challenge-progress'],
  ]) {
    const title = document.getElementById(id)!;
    title.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(document.activeElement).toBe(title);
    expect(title.scrollIntoView).toHaveBeenCalledOnce();
  }
});

it('activates the displayed wallet once and refreshes its real start amount', async () => {
  let enrolled = false;
  rpc.mockImplementation(async (name, args) => {
    if (name === 'fn_bankroll_challenge_my_status')
      return {
        data: {
          signed_in: true,
          enrolled,
          status: enrolled ? 'active' : undefined,
          start_amount: 12.5,
          wallet_balance: 12.5,
        },
      };
    if (name === 'fn_bankroll_challenge_board') return { data: { allowed: false } };
    if (!args)
      return {
        data: { mode: 'activate', club_id: 'club', club_name: 'My Club', balance: 12.5, seq: '12' },
      };
    enrolled = true;
    return { data: { mode: 'entered' } };
  });
  render(<BankrollChallengePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Join / Activate' }));
  expect(await screen.findByText('Challenge In Progress')).toBeTruthy();
  expect(rpc).toHaveBeenCalledWith('fn_bankroll_challenge_entry', {
    p_action: 'activate',
    p_balance: 12.5,
    p_club: 'club',
    p_seq: '12',
  });
  expect(screen.queryByText('Join / Activate')).toBeNull();
});

it('does not submit a surrender on review or cancel', async () => {
  rpc.mockImplementation(async (name) => ({
    data:
      name === 'fn_bankroll_challenge_my_status'
        ? { signed_in: true, enrolled: false }
        : name === 'fn_bankroll_challenge_entry'
          ? { mode: 'surrender', balance: 55, club_name: 'My Club' }
          : { allowed: false },
  }));
  render(<BankrollChallengePage />);
  fireEvent.click(await screen.findByText('Review Entry Options'));
  expect(screen.getByText(/Permanently Sends 55/)).toBeTruthy();
  fireEvent.click(screen.getByText('Keep My Chips'));
  expect(rpc.mock.calls.every((args) => !args[1])).toBe(true);
});

it('records device sighting before preview and guides zero-balance players to the club cashier', async () => {
  rpc.mockImplementation(async (name) => ({
    data:
      name === 'fn_bankroll_challenge_my_status'
        ? { signed_in: true, enrolled: false }
        : name === 'fn_bankroll_challenge_entry'
          ? { mode: 'deposit', club_id: 'club-1', club_name: 'Kings Club', balance: 0, seq: '0' }
          : { allowed: false },
  }));
  render(
    <MemoryRouter>
      <BankrollChallengePage />
    </MemoryRouter>
  );
  const link = await screen.findByRole('link', { name: 'Open Cashier' });
  expect(link.getAttribute('href')).toBe('/clubs/club-1/cashier');
  expect(reportDeviceSighting).toHaveBeenCalledWith('owner');
});

it('submits confirmed surrender, emits BALANCE_UPDATED, and shows non-empty deposit_required notice', async () => {
  const emitSpy = vi.spyOn(masterBus, 'emit');
  let surrendered = false;
  rpc.mockImplementation(async (name, args) => {
    if (name === 'fn_bankroll_challenge_my_status')
      return { data: { signed_in: true, enrolled: false } };
    if (name === 'fn_bankroll_challenge_board') return { data: { allowed: false } };
    if (!args) {
      return {
        data: surrendered
          ? {
              mode: 'deposit_required',
              club_id: 'club-1',
              club_name: 'Kings Club',
              balance: 10,
              seq: '42',
              message:
                'Your Surrender Is Recorded, But Your Kings Club Wallet Currently Holds 10 Chips. Clear Your Wallet To Zero Before Making A Single 25-Chip Deposit To Activate.',
            }
          : {
              mode: 'surrender',
              club_id: 'club-1',
              club_name: 'Kings Club',
              balance: 55,
              seq: '41',
            },
      };
    }
    surrendered = true;
    return { data: { mode: 'deposit_required' } };
  });
  render(
    <MemoryRouter>
      <BankrollChallengePage />
    </MemoryRouter>
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Review Entry Options' }));
  fireEvent.click(screen.getByRole('button', { name: 'Give Up 55 Chips' }));
  expect(await screen.findByText(/Currently Holds 10 Chips/)).toBeTruthy();
  expect(screen.queryByText(/Into Your Empty/)).toBeNull();
  expect(emitSpy).toHaveBeenCalledWith('BALANCE_UPDATED', {
    source: 'bankroll_challenge_surrender',
  });
  emitSpy.mockRestore();
});

it('shows wallet-changed and blocked notices without offering broken action buttons', async () => {
  rpc.mockImplementation(async (name, args) => {
    if (name === 'fn_bankroll_challenge_my_status')
      return { data: { signed_in: true, enrolled: false } };
    if (name === 'fn_bankroll_challenge_board') return { data: { allowed: false } };
    if (!args) {
      return {
        data: {
          mode: 'activate',
          club_id: 'club-1',
          club_name: 'Kings Club',
          balance: 15,
          seq: '7',
        },
      };
    }
    return {
      data: {
        mode: 'changed',
        message: 'Your Wallet Changed. Check The New Balance Before Continuing.',
      },
    };
  });
  render(<BankrollChallengePage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Join / Activate' }));
  expect(
    await screen.findByText('Your Wallet Changed. Check The New Balance Before Continuing.')
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Join / Activate' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Refresh Status' })).toBeTruthy();
});
