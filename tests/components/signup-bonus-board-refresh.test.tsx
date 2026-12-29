import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import BankrollChallengePage from '../../src/pages/BankrollChallengePage';

const { rpc, getSession } = vi.hoisted(() => ({ rpc: vi.fn(), getSession: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc, auth: { getSession } } }));
vi.mock('../../src/components/lobby/ArenaWorkspaceHeader', () => ({ default: () => null }));

beforeEach(() => {
  rpc.mockReset();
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
  expect(screen.getByText(/permanently sends 55/)).toBeTruthy();
  fireEvent.click(screen.getByText('Keep My Chips'));
  expect(rpc.mock.calls.every((args) => !args[1])).toBe(true);
});
