import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
import {
  DepositRequestsPanel,
  PromoResultsPanel,
  RecentPayouts,
} from '../../src/components/lobby/PromoHostPanels';

const ask = (over = {}) => ({
  id: 'q1',
  player: 'RiverRat',
  player_number: 1042,
  title: 'First Deposit Bonus',
  kind: 'deposit_match',
  asked_at: '2026-12-24T18:00:00Z',
  last_asked_at: '2026-12-24T18:00:00Z',
  times: 2,
  status: 'waiting',
  ...over,
});
const onRead = vi.fn();
const answer = (data: unknown) => rpc.mockResolvedValue({ data, error: null });
beforeEach(() => {
  rpc.mockReset();
  onRead.mockReset();
});
afterEach(cleanup);

it('lists who asked, and puts one away through the same door', async () => {
  answer({ allowed: true, scope: 'club', waiting: 1, requests: [ask()] });
  render(<DepositRequestsPanel clubId="c1" round={1} onRead={onRead} />);
  expect(await screen.findByText('RiverRat')).toBeTruthy();
  expect(screen.getByText('Waiting For You')).toBeTruthy();
  answer({ allowed: true, scope: 'club', waiting: 0, requests: [] });
  fireEvent.click(screen.getByRole('button', { name: 'Put Away' }));
  await screen.findByText(/Check Your Phone For Deposit Texts/);
  expect(rpc).toHaveBeenLastCalledWith('fn_club_promo_deposit_requests', {
    p_club_id: 'c1',
    p_dismiss: 'q1',
  });
});

it('keeps the request on screen when it could not be put away', async () => {
  answer({ allowed: true, scope: 'club', waiting: 1, requests: [ask()] });
  render(<DepositRequestsPanel clubId="c1" round={1} onRead={onRead} />);
  await screen.findByText('RiverRat');
  rpc.mockResolvedValue({ data: null, error: new Error('no') });
  fireEvent.click(screen.getByRole('button', { name: 'Put Away' }));
  await screen.findByText(/Was Not Put Away/);
  expect(screen.getByText('RiverRat')).toBeTruthy();
});

it('shows a player neither the requests nor the results', async () => {
  answer({ allowed: false });
  const { container } = render(
    <>
      <DepositRequestsPanel clubId="c1" round={1} onRead={onRead} />
      <PromoResultsPanel clubId="c1" round={1} onRead={onRead} />
    </>
  );
  await waitFor(() => expect(onRead).toHaveBeenCalledTimes(2));
  expect(container.innerHTML).toBe('');
});

it('compares deposits with the players held out, and only when there are some', async () => {
  const result = {
    id: 'dep',
    title: 'First Deposit Bonus',
    kind: 'deposit_match',
    status: 'live',
    shown: 200,
    opened: 64,
    started: 21,
    claimed: 9,
    chips_paid: 212.5,
    depositors: 20,
    chips_deposited: 1480,
    held_out: { players: 20, depositors: 1 },
  };
  answer({ allowed: true, campaigns: [result, { ...result, id: 'b', title: 'B', held_out: {} }] });
  render(<PromoResultsPanel clubId="c1" round={1} onRead={onRead} />);
  await screen.findByText('First Deposit Bonus');
  expect(screen.getAllByText(/Held Out Deposited Anyway/)).toHaveLength(1);
  expect(screen.getByText(/10% Of The 200 Shown It Deposited/).textContent).toContain(
    '5% Of The 20 Held Out'
  );
});

it('says a panel could not be read, and prints nothing in its place', async () => {
  rpc.mockResolvedValue({ data: null, error: new Error('down') });
  const { container } = render(<PromoResultsPanel clubId="c1" round={1} onRead={onRead} />);
  await waitFor(() => expect(onRead).toHaveBeenCalledWith(true));
  expect(container.innerHTML).toBe('');
});

it('shows recent payouts without a player, or nothing at all', async () => {
  answer({ payouts: [{ amount: 25, title: 'Midnight Drop', paid_at: '2026-12-24T06:10:00Z' }] });
  const { unmount } = render(<RecentPayouts clubId="c1" round={1} />);
  await screen.findByText('25 Promo Chips');
  unmount();
  answer({ payouts: [] });
  const { container } = render(<RecentPayouts clubId="c1" round={1} />);
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
  expect(container.innerHTML).toBe('');
});
