import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const notices = vi.hoisted(
  () =>
    new Set<
      (event: { payload: { notification: { data: { club_id: string; source: string } } } }) => void
    >()
);
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: (_: string, fn: Parameters<typeof notices.add>[0]) => {
      notices.add(fn);
      return () => notices.delete(fn);
    },
  },
}));
import { depositMessageHref } from '../../src/lib/depositInbox';
import { loadInbox, initialInboxQuery } from '../../src/lib/depositInbox';
import { UnreadDepositBadge } from '../../src/components/lobby/DepositBadge';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
import {
  DepositRequestsPanel,
  PromoResultsPanel,
  RecentPayouts,
} from '../../src/components/lobby/PromoHostPanels';

const ask = (over = {}) => ({
  id: 'q1',
  user_id: 'p1',
  assigned_id: 'me',
  assigned_name: 'Owner',
  can_edit: true,
  can_contact: true,
  updated_at: 'v1',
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
const panel = (club = 'c1', round = 1) => (
  <MemoryRouter>
    <DepositRequestsPanel clubId={club} round={round} onRead={onRead} />
  </MemoryRouter>
);
const action = () => {
  expect(rpc.mock.calls[rpc.mock.calls.length - 1]?.[0]).toBe('fn_manage_deposit_requests');
  return rpc.mock.calls[rpc.mock.calls.length - 1]?.[1];
};
const reply = (row = {}, over = {}) => ({
  allowed: true,
  scope: 'club',
  actor_id: 'me',
  available: true,
  waiting: 1,
  staff: [
    { id: 'me', name: 'Alice' },
    { id: 'other', name: 'Bob' },
  ],
  requests: [ask(row)],
  ...over,
});
const button = (name: string) => screen.getByRole('button', { name });

it('lists who asked, and puts one away through the same door', async () => {
  answer({ allowed: true, actor_id: 'me', scope: 'club', waiting: 1, requests: [ask()] });
  render(panel());
  expect(await screen.findByText('RiverRat')).toBeTruthy();
  expect(screen.getByText('Waiting For You')).toBeTruthy();
  answer({ allowed: true, actor_id: 'me', scope: 'club', waiting: 0, requests: [] });
  fireEvent.click(screen.getByText('RiverRat'));
  fireEvent.click(screen.getByRole('button', { name: 'Put Away' }));
  await screen.findByText(/Check Your Phone For Deposit Texts/);
  expect(action()).toMatchObject({
    p_action: 'dismiss',
    p_club_id: 'c1',
    p_payload: { request_id: 'q1', updated_at: 'v1' },
  });
});

it('keeps the request on screen when it could not be put away', async () => {
  answer({ allowed: true, actor_id: 'me', scope: 'club', waiting: 1, requests: [ask()] });
  render(panel());
  await screen.findByText('RiverRat');
  rpc.mockResolvedValue({ data: null, error: new Error('no') });
  fireEvent.click(screen.getByText('RiverRat'));
  fireEvent.click(screen.getByRole('button', { name: 'Put Away' }));
  await screen.findByText(/Change Unconfirmed/);
  // Happy DOM does not reflect an ancestor fieldset in :disabled.
  const controls = button('Put Away').closest('fieldset');
  expect(controls?.disabled).toBe(true);
  expect(controls?.contains(button('Message Player'))).toBe(true);
  expect(screen.getByText('RiverRat')).toBeTruthy();
  answer(reply());
  fireEvent.click(button('Refresh'));
  await waitFor(() => expect(controls?.disabled).toBe(false));
  expect(action().p_action).toBe('read');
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

it('opens one request, confirms seen with its revision, and exposes drafts only to its handler', async () => {
  answer(
    reply(
      {
        unread: true,
        delivery: 'read',
        push: 'sent',
        conversation_id: 'conv',
        message_id: 'msg',
        registered_at: '2026-12-22T03:00:00Z',
        eligible: true,
      },
      { unread: 1 }
    )
  );
  render(panel());
  await screen.findByText('RiverRat');
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(action()).toMatchObject({
    p_action: 'read',
    p_payload: { search: '', sort: 'newest', filter: 'open', offset: 0 },
  });
  answer(
    reply({
      delivery: 'read',
      push: 'sent',
      conversation_id: 'conv',
      message_id: 'msg',
      registered_at: '2026-12-22T03:00:00Z',
      eligible: true,
    })
  );
  fireEvent.click(screen.getByText('RiverRat'));
  await waitFor(() => expect(screen.queryByText('New')).toBeNull());
  expect(action()).toMatchObject({
    p_action: 'seen',
    p_payload: { request_id: 'q1', updated_at: 'v1' },
  });
  expect(screen.getByText('Read')).toBeTruthy();
  expect(screen.getByText('Push · Sent')).toBeTruthy();
  expect(screen.getByText('Eligible')).toBeTruthy();
  expect(screen.getByText('Player Profile').getAttribute('href')).toBe('/profile/p1');
  expect(button('Deposit Instructions')).toBeTruthy();
  expect(rpc).toHaveBeenCalledTimes(2);
  const loaded = await loadInbox('c1', 'read', initialInboxQuery);
  const link = new URL(
    depositMessageHref(loaded!.requests[0], 'Open Cashier'),
    'https://smarter.poker'
  );
  expect(link.searchParams.get('recipientId')).toBe('p1');
  expect(link.searchParams.get('conversation')).toBe('conv');
  expect(link.searchParams.get('message')).toBe('msg');
  expect(link.searchParams.get('suggest')).toContain('Cashier');
});

it('hands off to an authorized colleague without leaving a second reply button', async () => {
  answer(reply({ delivery: 'failed', can_retry: true, push: 'failed' }));
  render(panel());
  fireEvent.click(await screen.findByText('RiverRat'));
  expect(button('Retry Delivery')).toBeTruthy();
  answer(
    reply({
      assigned_id: 'other',
      assigned_name: 'Bob',
      can_edit: false,
      can_contact: false,
      delivery: 'pending',
    })
  );
  fireEvent.change(screen.getByLabelText('Assigned To'), { target: { value: 'other' } });
  await screen.findByText('Assigned To Bob');
  expect(action()).toMatchObject({
    p_action: 'assign',
    p_payload: { request_id: 'q1', assignee_id: 'other', updated_at: 'v1' },
  });
  for (const name of [
    'Message Player',
    'Retry Delivery',
    'Mark Contacted',
    'Put Away',
    'Assigned To',
    'Private Note',
    'Acknowledge',
  ])
    expect(screen.queryByText(name)).toBeNull();
});

it('never offers an opted-out player a message or delivery retry, and agents get no team selectors', async () => {
  answer(
    reply(
      { delivery: 'failed', can_contact: false },
      { scope: 'agent', can_manage_host: true, can_manage_backup: true }
    )
  );
  render(panel());
  fireEvent.click(await screen.findByText('RiverRat'));
  expect(screen.getByText('Messaging Unavailable')).toBeTruthy();
  for (const name of [
    'Message Player',
    'Retry Delivery',
    'Acknowledge',
    'Deposit Instructions',
    'Backup Recipient',
    'Assigned To',
    'Send Missed Summary To My Inbox',
  ])
    expect(screen.queryByText(name)).toBeNull();
});

it('keeps a draft when a second device changes a note and prevents overwriting its new revision', async () => {
  answer(reply({ note: 'On Tuesday' }));
  render(panel());
  fireEvent.click(await screen.findByText('RiverRat'));
  const box = screen.getByRole('textbox', { name: 'Private Note' }) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: 'On Wednesday' } });
  answer(reply({ note: 'On Thursday', updated_at: 'v2' }));
  fireEvent(window, new Event('online'));
  await screen.findByText(/Note Changed Elsewhere/);
  expect(box.value).toBe('On Wednesday');
  expect(button('Save Note').hasAttribute('disabled')).toBe(true);
  fireEvent.click(button('Reload Note'));
  expect(box.value).toBe('On Thursday');
  fireEvent.change(box, { target: { value: '' } });
  answer(reply({ note: '', updated_at: 'v3' }, { feedback: 'Note Removed' }));
  fireEvent.click(button('Delete Note'));
  await screen.findByText('Note Removed');
  expect(action()).toMatchObject({ p_action: 'note', p_payload: { note: '', updated_at: 'v2' } });
});

it('searches and pages the archive server-side, restores without sending any message', async () => {
  answer(reply());
  render(panel());
  await screen.findByText('RiverRat');
  answer(reply({ dismissed_at: '2026-12-28T02:00:00Z' }, { has_more: true, total: 104 }));
  fireEvent.change(screen.getByLabelText('Show Requests'), { target: { value: 'archived' } });
  await screen.findByText('Restore');
  expect(screen.queryByText('Message Player')).toBeNull();
  fireEvent.change(screen.getByLabelText('Search Deposit Requests'), {
    target: { value: ' 1042 ' },
  });
  fireEvent.click(button('Search'));
  await waitFor(() =>
    expect(action()).toMatchObject({
      p_action: 'read',
      p_payload: { filter: 'archived', search: '1042', offset: 0 },
    })
  );
  fireEvent.change(screen.getByLabelText('Sort Requests'), { target: { value: 'oldest' } });
  await waitFor(() => expect(action().p_payload.sort).toBe('oldest'));
  answer(
    reply({ dismissed_at: '2026-12-28T02:00:00Z' }, { has_more: false, offset: 100, total: 104 })
  );
  fireEvent.click(button('Next'));
  await waitFor(() => expect(button('Next').hasAttribute('disabled')).toBe(true));
  expect(action().p_payload.offset).toBe(100);
  answer(reply({}, { requests: [] }));
  fireEvent.click(button('Restore'));
  await screen.findByText('No Matching Requests.');
  expect(rpc.mock.calls.map(([, p]) => p.p_action)).toEqual([
    'read',
    'read',
    'read',
    'read',
    'read',
    'restore',
  ]);
});

it('refreshes after notification and rejects a late read from a previous club', async () => {
  let resolve!: (v: unknown) => void;
  rpc.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  const page = render(panel());
  answer(reply({ player: 'Second' }));
  page.rerender(panel('c2'));
  await screen.findByText('Second');
  await act(async () => resolve({ data: reply() }));
  expect(screen.queryByText('RiverRat')).toBeNull();
  const notify = (club_id: string) =>
    notices.forEach((fn) =>
      fn({ payload: { notification: { data: { club_id, source: 'promo_deposit_request' } } } })
    );
  act(() => notify('c1'));
  expect(rpc).toHaveBeenCalledTimes(2);
  answer({ allowed: false });
  act(() => notify('c2'));
  await waitFor(() => expect(screen.queryByText('Second')).toBeNull());
  expect(rpc).toHaveBeenCalledTimes(3);
});

it('falls back to read-only historical data only for a missing RPC', async () => {
  rpc
    .mockResolvedValueOnce({ error: { code: 'PGRST202' } })
    .mockResolvedValueOnce({ data: reply() });
  render(panel());
  await screen.findByText('RiverRat');
  expect(screen.queryByText('Message Player')).toBeNull();
  expect(screen.getByText(/Read Only/)).toBeTruthy();
  expect(rpc).toHaveBeenLastCalledWith('fn_club_promo_deposit_requests', {
    p_club_id: 'c1',
    p_dismiss: null,
  });
  rpc.mockResolvedValueOnce({ error: { code: '42501' } });
  fireEvent.click(button('Refresh'));
  await screen.findByText(/Could Not Refresh/);
  expect(screen.queryByText('RiverRat')).toBeNull();
  expect(rpc).toHaveBeenCalledTimes(3);
});

it('loads just counts for a badge and clears the number after revocation', async () => {
  answer({ allowed: true, unread: 3 });
  render(<UnreadDepositBadge clubId="c1" />);
  await screen.findByLabelText('3 Unread Deposit Requests');
  expect(action()).toEqual({ p_action: 'count', p_club_id: 'c1', p_payload: {} });
  answer({ allowed: false, unread: 3 });
  fireEvent(window, new Event('focus'));
  await waitFor(() => expect(screen.queryByLabelText('3 Unread Deposit Requests')).toBeNull());
});

it('tests notifications, backup, availability and recovery explicitly, with whole-inbox response figures', async () => {
  const view = reply(
    { delivery: 'failed', can_retry: true },
    {
      can_manage_host: true,
      can_manage_backup: true,
      health: { messenger: true, push: false },
      stats: { requests: 8, deposited: 2, deposit_amount: 200, bonus_amount: 50, avg_seconds: 600 },
    }
  );
  answer(view);
  render(panel());
  fireEvent.click(await screen.findByText(/Notifications And Results/));
  expect(screen.getByText('25%')).toBeTruthy();
  expect(screen.getByText('10 Min')).toBeTruthy();
  expect(screen.getByText(/Push · Check Setup/)).toBeTruthy();
  answer({ ...view, feedback: 'Test Queued' });
  fireEvent.click(button('Test My Notifications'));
  await screen.findByText('Test Queued');
  expect(action().p_action).toBe('test');
  answer({ ...view, feedback: 'Summary Sent' });
  fireEvent.click(button('Send Missed Summary To My Inbox'));
  await screen.findByText('Summary Sent');
  expect(action().p_action).toBe('summary');
  answer({ ...view, available: false, feedback: 'Away Saved' });
  fireEvent.change(screen.getByLabelText('My Availability'), { target: { value: 'off' } });
  await screen.findByText('Away Saved');
  expect(action()).toMatchObject({ p_action: 'availability', p_payload: { available: false } });
  answer({ ...view, backup_id: 'other', feedback: 'Backup Set' });
  fireEvent.change(screen.getByLabelText('Backup Recipient'), { target: { value: 'other' } });
  await screen.findByText('Backup Set');
  expect(action()).toMatchObject({ p_action: 'backup', p_payload: { backup_id: 'other' } });
  fireEvent.click(screen.getByText('RiverRat'));
  answer(reply({ delivery: 'delivered', push: 'queued' }));
  fireEvent.click(button('Retry Delivery'));
  await screen.findByText('Delivered');
  expect(action()).toMatchObject({ p_action: 'retry', p_payload: { request_id: 'q1' } });
  answer(reply({ status: 'answered', answered_at: '2026-12-25T04:00:00Z' }));
  fireEvent.click(button('Mark Contacted'));
  await screen.findByText('Contacted');
  expect(action().p_action).toBe('contacted');
});

it('uses the request terms and history and respects server permissions for a co-owner', async () => {
  answer(
    reply(
      {
        delivery: 'failed',
        terms: { match_percent: 25, min_deposit: 10, max_bonus: 250 },
        history: [{ event: 'assign', target: 'other', at: '2026-12-25T12:00:00Z' }],
      },
      { can_manage_host: false }
    )
  );
  render(panel());
  fireEvent.click(await screen.findByText('RiverRat'));
  expect(screen.getByText(/25%.*10 Chips.*250 Bonus Chips/)).toBeTruthy();
  fireEvent.click(screen.getByText('Request History'));
  expect(screen.getByText(/Assigned · Bob/)).toBeTruthy();
  for (const name of [
    'Test My Notifications',
    'My Availability',
    'Retry Delivery',
    'Send Missed Summary To My Inbox',
  ])
    expect(screen.queryByText(name)).toBeNull();
});

it('records prior contact on an unassigned draft without authorizing new outreach', async () => {
  const historical = {
    delivery: 'legacy',
    assigned_id: null,
    assigned_name: null,
    can_contact: false,
  };
  answer(reply(historical));
  render(panel());
  fireEvent.click(await screen.findByText('RiverRat'));
  expect(screen.queryByText('Message Player')).toBeNull();
  expect(screen.queryByText('Retry Delivery')).toBeNull();
  expect(screen.getByText('Records Prior Contact Only. No Message Is Sent.')).toBeTruthy();
  answer(reply({ ...historical, assigned_id: 'me', status: 'answered' }));
  fireEvent.click(button('Mark Contacted'));
  await screen.findByText('Contacted');
  expect(action()).toMatchObject({
    p_action: 'contacted',
    p_payload: { request_id: 'q1', updated_at: 'v1' },
  });
  expect(screen.queryByText('Mark Contacted')).toBeNull();
  expect(screen.queryByText('Message Player')).toBeNull();
});
