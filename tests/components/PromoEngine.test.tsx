import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ClubPromotions from '../../src/components/lobby/ClubPromotions';
import { clearClubPromoReady } from '../../src/lib/clubPromoReady';

const mock = vi.hoisted(() => ({ rpc: vi.fn(), emit: vi.fn() }));
vi.mock('../../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => undefined }));
vi.mock('../../src/hooks/useVipMenuOffer', () => ({
  useVipMenuOffer: () => ({ offer: null, localVip: false }),
}));
// Its own numbers have their own test (clubPromoNumbers.test.ts).
vi.mock('../../src/hooks/useClubPromoNumbers', () => ({ useClubPromoNumbers: () => ({}) }));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: mock.emit, subscribe: () => () => undefined },
}));
vi.mock('../../src/lib/supabase', () => {
  const q: Record<string, unknown> = {};
  for (const f of ['select', 'eq', 'in', 'or', 'order', 'limit']) q[f] = () => q;
  q.maybeSingle = async () => ({ data: { union_id: null } });
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
  return { supabase: { rpc: mock.rpc, from: () => q } };
});

const base = { banner: 'fallback', icon: 'claim-reward', cadence: 'once', play_through: 4 };
const deposit = {
  ...base,
  id: 'dep',
  kind: 'deposit_match',
  title: 'First Deposit Bonus',
  match_percent: 25,
  max_bonus: 250,
  state: 'open',
  amount: 50,
};
const task = {
  ...base,
  id: 'task',
  kind: 'micro_task',
  title: 'Join The Site',
  reward: 3,
  amount: 3,
  state: 'open',
  task_url: 'https://www.example.com/x',
  task_steps: 'Sign Up There',
};
const soon = {
  ...base,
  id: 'soon',
  kind: 'chip_drop',
  title: 'Midnight Drop',
  reward: 5,
  amount: 5,
  state: 'soon',
  opens_at: '2099-01-01T05:00:00Z',
};
let campaigns: unknown[];
let engine: Record<string, unknown>;
let claim: () => unknown;
beforeEach(() => {
  status = eligible;
  clearClubPromoReady();
  campaigns = [task, soon, deposit];
  engine = { allowed: false };
  claim = () => ({ data: { state: 'claimed', paid: true, amount: 50 } });
  mock.emit.mockReset();
  mock.rpc.mockReset();
  mock.rpc.mockImplementation(async (name: string) => {
    if (name === 'fn_my_first_deposit_request') return { data: status };
    if (name === 'fn_club_promo_ready') return { data: { campaigns, failed: [] } };
    if (name === 'fn_club_promo_engine') return { data: engine };
    if (name === 'fn_club_promo_claim') return claim();
    return { data: null };
  });
});
afterEach(cleanup);
const summary = vi.fn();
const page = (view: 'all' | 'active' | 'upcoming' | 'micro' = 'all') =>
  render(
    <MemoryRouter>
      <ClubPromotions
        clubId="club"
        userId="me"
        triviaHref={null}
        onInvite={vi.fn()}
        tracked
        onTournament={vi.fn()}
        onSummary={summary}
        view={view}
      />
    </MemoryRouter>
  );
const claims = () => mock.rpc.mock.calls.filter(([n]) => n === 'fn_club_promo_claim');

it('includes the first deposit bonus in Start Here and claims it once per tap', async () => {
  page();
  const name = await screen.findByText('25% First Deposit Bonus');
  const start = screen.getAllByRole('region')[0];
  expect(start.getAttribute('aria-label')).toBe('Start Here');
  const deposit = screen.getByRole('region', { name: 'First Deposit Bonus' });
  expect(start.contains(deposit) && deposit.contains(name)).toBe(true);
  const card = name.closest('button')!;
  fireEvent.click(card);
  fireEvent.click(card);
  expect(await screen.findByText('50 Promo Chips Are In Your Wallet')).toBeTruthy();
  expect(claims()).toHaveLength(1);
  expect(claims()[0][1]).toEqual({ p_club_id: 'club', p_campaign_id: 'dep', p_proof: null });
  expect(mock.emit).toHaveBeenCalledWith('BALANCE_UPDATED', expect.anything());
});

it('never says paid when the answer was lost', async () => {
  claim = () => ({ error: new Error('down') });
  page();
  fireEvent.click((await screen.findByText('25% First Deposit Bonus')).closest('button')!);
  expect(await screen.findByText('This Promo Could Not Be Claimed. Please Try Again')).toBeTruthy();
  expect(mock.emit).not.toHaveBeenCalled();
});

it('each pill counts exactly the cards its view shows', async () => {
  // Live on 2026-12-22 the page showed 14 offers under "0 Active, 5 All Offers".
  const shown = async (view: 'all' | 'active' | 'upcoming' | 'micro') => {
    cleanup();
    summary.mockClear();
    const drawn = page(view);
    await waitFor(() => expect(summary).toHaveBeenCalled());
    return drawn.container.querySelectorAll('.promo-card').length;
  };
  const active = await shown('active');
  const said = summary.mock.calls.at(-1)![0];
  expect(active).toBeGreaterThan(5);
  expect(said).toEqual({ active, upcoming: await shown('upcoming'), micro: await shown('micro') });
  expect(await shown('all')).toBe(said.active + said.upcoming + said.micro);
});

it('an offer still to open, or an owner looking at one, is not greyed out', async () => {
  campaigns = [soon, { ...deposit, state: 'blocked', reason: 'staff', amount: 0 }];
  page();
  const ahead = (await screen.findByText('Midnight Drop')).closest('button') as HTMLButtonElement;
  const mine = screen.getByText('25% First Deposit Bonus').closest('button') as HTMLButtonElement;
  for (const card of [ahead, mine]) {
    expect(card.className).toContain('promo-card--ahead');
    // A press anywhere on a promo opens it (Dan, 2026-12-22).
    expect(card.disabled).toBe(false);
    expect(card.getAttribute('aria-expanded')).toBe('false');
  }
  expect(mine.dataset.action).toBe('Preview');
  fireEvent.click(ahead);
  expect(ahead.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('list', { name: 'Midnight Drop Details' }).textContent).toContain(
    '5 Promo Chips'
  );
});

const first = {
  ...deposit,
  state: 'deposit',
  min_deposit: 10,
  winnings_play_through: 2,
  amount: 0,
  contact_phone: '+17085550100',
};
const eligible = {
  can_request: true,
  host_name: 'Casey',
  available: true,
  terms: {
    match_percent: 25,
    max_bonus: 250,
    min_deposit: 10,
    play_through: 4,
    winnings_play_through: 2,
  },
};
const pending = {
  ...eligible,
  recorded: true,
  messaged: false,
  request_id: 'request-id',
  status: 'waiting',
  retry_at: '2020-01-01T00:00:00Z',
};
const delivered = {
  ...pending,
  messaged: true,
  delivered_at: '2026-12-29T12:01:00Z',
  conversation_id: 'ca4c89ef-745d-46d6-9841-c3d52e79dc39',
};
let status: Record<string, unknown>;
const requests = () =>
  mock.rpc.mock.calls.filter(([name]) => name === 'fn_club_promo_deposit_request');

it('keeps private texts separate and retries only the saved request after a delivery failure', async () => {
  campaigns = [first];
  page();
  const sms = await screen.findByRole('link', { name: /Text To Deposit/ });
  expect(sms.textContent).toContain('708-555-0100');
  const href = decodeURIComponent(sms.getAttribute('href')!);
  expect(href.startsWith('sms:+17085550100?body=Hi, I Would Like To Make My First Deposit')).toBe(
    true
  );
  expect(href).toContain('25% First Deposit Bonus');
  expect(requests()).toHaveLength(0);
  status = pending;
  mock.rpc.mockResolvedValueOnce({ data: pending });
  const send = screen.getByRole('button', { name: 'Request Bonus In Messenger' });
  fireEvent.click(send);
  fireEvent.click(send);
  expect(await screen.findByText(/Request Saved For Casey. Message Pending/)).toBeTruthy();
  expect(requests()).toHaveLength(1);
  expect(mock.rpc).toHaveBeenCalledWith('fn_club_promo_deposit_request', {
    p_club_id: 'club',
    p_campaign_id: 'dep',
  });
  status = delivered;
  mock.rpc.mockResolvedValueOnce({ data: delivered });
  fireEvent.click(screen.getByRole('button', { name: 'Retry Message' }));
  expect(await screen.findByText(/Request Sent In Messenger To Casey/)).toBeTruthy();
  expect(mock.rpc).toHaveBeenCalledWith('fn_retry_first_deposit_message', {
    p_request_id: 'request-id',
  });
  expect(requests()).toHaveLength(1);
  expect(screen.getByRole('link', { name: 'Open Messenger' }).getAttribute('href')).toBe(
    '/hub/messenger?conversation=' + delivered.conversation_id
  );
  expect(screen.queryByRole('button', { name: 'Retry Message' })).toBeNull();
});

it('reads back after a timeout, guards retries while offline and reconnects to the same conversation', async () => {
  campaigns = [first];
  page();
  const send = await screen.findByRole('button', { name: 'Request Bonus In Messenger' });
  mock.rpc
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ error: new Error('offline') });
  fireEvent.click(send);
  expect(await screen.findByText(/Delivery Unconfirmed/)).toBeTruthy();
  expect(screen.queryByText('Request Bonus In Messenger')).toBeNull();
  status = { ...delivered, status: 'answered', answered_at: '2026-12-29T12:01:07Z' };
  fireEvent(window, new Event('online'));
  expect(await screen.findByText('Your Request With Casey Is Marked Answered.')).toBeTruthy();
  expect(requests()).toHaveLength(1);
  cleanup();
  page();
  expect(await screen.findByRole('link', { name: 'Open Messenger' })).toBeTruthy();
  expect(requests()).toHaveLength(1);
});

it('shows saved status through cooldown, never treats SMS history as a message and rechecks eligibility', async () => {
  campaigns = [first];
  status = { ...pending, retry_at: '2099-01-01T00:00:00Z' };
  page();
  expect(await screen.findByText(/Check Again In A Minute/)).toBeTruthy();
  expect(screen.queryByText('Retry Message')).toBeNull();
  status = { ...pending, can_request: false, delivery: 'legacy' };
  fireEvent.click(screen.getByRole('button', { name: 'Check Status' }));
  expect(await screen.findByText('This Offer Is Unavailable For Your Account.')).toBeTruthy();
  expect(screen.queryByRole('link', { name: /Text To Deposit/ })).toBeNull();
  status = { ...pending, delivery: 'legacy', available: false };
  fireEvent.click(screen.getByRole('button', { name: 'Check Eligibility' }));
  expect(await screen.findByText(/Replies May Take Longer/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Request Bonus In Messenger' })).toBeTruthy();
  expect(requests()).toHaveLength(0);
});

it('calculates the capped match locally using fresh terms and rounds positive half-cents up', async () => {
  campaigns = [first];
  page();
  await screen.findByText('Request Bonus In Messenger');
  fireEvent.click(screen.getByText('25% First Deposit Bonus'));
  const input = screen.getByLabelText('Deposit In Chips');
  const change = (value: string) => fireEvent.change(input, { target: { value } });
  change('9.99');
  expect(screen.getByText('Minimum Deposit Is 10 Chips.')).toBeTruthy();
  change('10,02');
  expect(screen.getByText(/10.02 Deposit \+ 2.51 Promo = 12.53 Total Chips/)).toBeTruthy();
  change('2000');
  expect(screen.getByText(/2,000 Deposit \+ 250 Promo = 2,250 Total Chips/)).toBeTruthy();
  change('1e3');
  expect(screen.getByText(/Enter A Positive Amount/)).toBeTruthy();
  expect(screen.getByText(/4x Promo Chips And 2x Promo Winnings/)).toBeTruthy();
  expect(screen.getByText(/Each Fee Counts Only Once/)).toBeTruthy();
  expect(requests()).toHaveLength(0);
});

it('keeps the original host cap on a saved request and clears the conversation on account change', async () => {
  campaigns = [{ ...first, max_bonus: 500 }];
  status = delivered;
  const view = page();
  await screen.findByRole('link', { name: 'Open Messenger' });
  fireEvent.click(screen.getByText('25% First Deposit Bonus'));
  fireEvent.change(screen.getByLabelText('Deposit In Chips'), { target: { value: '2000' } });
  expect(screen.getByText(/250 Promo = 2,250 Total Chips/)).toBeTruthy();
  status = { can_request: false };
  view.rerender(
    <MemoryRouter>
      <ClubPromotions
        clubId="club"
        userId="another"
        triviaHref={null}
        onInvite={vi.fn()}
        tracked
        onTournament={vi.fn()}
      />
    </MemoryRouter>
  );
  expect(screen.queryByRole('link', { name: 'Open Messenger' })).toBeNull();
  expect(await screen.findByText(/Unavailable For Your Account/)).toBeTruthy();
  expect(screen.queryByRole('link', { name: /Text To Deposit/ })).toBeNull();
});

it('never treats an in-app notification without a receipt as Messenger delivery', async () => {
  campaigns = [first];
  page();
  const send = await screen.findByRole('button', { name: 'Request Bonus In Messenger' });
  mock.rpc.mockResolvedValueOnce({ data: { recorded: true, notified: true } });
  fireEvent.click(send);
  expect(await screen.findByText(/Delivery Unconfirmed/)).toBeTruthy();
  expect(screen.queryByText('Open Messenger')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Check Status' }));
  expect(await screen.findByText('Request Bonus In Messenger')).toBeTruthy();
  expect(requests()).toHaveLength(1);
});

it('tells a host the bonus is off, and turns it on only with a number', async () => {
  campaigns = [{ ...deposit, state: 'blocked', reason: 'setup', amount: 0 }];
  const host = {
    allowed: true,
    scope: 'agent',
    title: 'First Deposit Bonus',
    match_percent: 25,
    ceiling: 250,
    enabled: false,
    phone: null,
    max_bonus: 250,
    club_on: true,
  };
  const saved: unknown[] = [];
  mock.rpc.mockImplementation(async (name: string, args: { p_payload?: unknown }) => {
    if (name === 'fn_club_promo_ready') return { data: { campaigns, failed: [] } };
    if (name === 'fn_club_promo_deposit_host') {
      if (!args.p_payload) return { data: host };
      saved.push(args.p_payload);
      return { data: { ...host, enabled: true, phone: '+13125550199', max_bonus: 40 } };
    }
    return { data: null };
  });
  page();
  // The switch waits on the tools side; the card's own press opens it.
  await screen.findByRole('button', { name: 'Agent Tools' });
  expect(screen.queryByRole('region', { name: 'First Deposit Bonus Switch' })).toBeNull();
  const card = screen
    .getAllByText('25% First Deposit Bonus')
    .map((el) => el.closest('button'))
    .find(Boolean)!;
  expect(card.dataset.action).toBe('Turn On');
  expect(card.textContent).toContain('Turn It On And Link Your Mobile Number');
  fireEvent.click(card);
  const panel = await screen.findByRole('region', { name: 'First Deposit Bonus Switch' });
  expect(panel.textContent).toContain('Your Downline Do Not See This Bonus Until You Turn It On');
  fireEvent.click(screen.getByRole('button', { name: 'Turn On' }));
  expect(await screen.findByText('Enter Your Mobile Number With Its Area Code First')).toBeTruthy();
  expect(saved).toHaveLength(0);
  fireEvent.change(screen.getByLabelText('Your Mobile Number'), {
    target: { value: '(312) 555-0199' },
  });
  fireEvent.change(screen.getByLabelText('Most Bonus For One Player'), {
    target: { value: '400' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Turn On' }));
  expect(await screen.findByText('Set The Most Bonus From 1 To 250 Chips')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Most Bonus For One Player'), { target: { value: '40' } });
  fireEvent.click(screen.getByRole('button', { name: 'Turn On' }));
  expect(
    await screen.findByText(
      'The Bonus Is On. Your Downline Can Request It In Messenger Or Text You'
    )
  ).toBeTruthy();
  expect(saved).toEqual([{ enabled: true, phone: '+13125550199', max_bonus: 40 }]);
});

it('a micro task opens its steps and link, then sends what the player did', async () => {
  claim = () => ({ data: { state: 'pending', amount: 3 } });
  page('micro');
  fireEvent.click((await screen.findByText('Join The Site')).closest('button')!);
  const link = screen.getByRole('link', { name: 'Open example.com' });
  expect(link.getAttribute('rel')).toContain('noopener');
  const send = screen.getByRole('button', { name: 'Send For Approval' }) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('What Did You Do There?'), { target: { value: 'dan99' } });
  fireEvent.click(send);
  expect(await screen.findByText('Sent. Your Chips Arrive When The Club Approves It')).toBeTruthy();
  expect(claims()[0][1].p_proof).toBe('dan99');
  expect(mock.emit).not.toHaveBeenCalled();
});

it('a player never sees the engine', async () => {
  page();
  await screen.findByText('Midnight Drop');
  expect(screen.queryByRole('region', { name: 'Promo Engine' })).toBeNull();
  expect(screen.queryByRole('group', { name: 'Page Side' })).toBeNull();
});

it('the owner launches a template in two taps and auto builds a week as drafts', async () => {
  engine = { allowed: true, funds: { union: 900 }, campaigns: [], reviews: [], saved: ['new1'] };
  page();
  fireEvent.click(await screen.findByRole('button', { name: 'Owner Tools' }));
  const panel = within(screen.getByRole('region', { name: 'Promo Engine' }));
  fireEvent.click(panel.getByRole('button', { name: 'Midnight Drop' }));
  fireEvent.click(panel.getByRole('button', { name: 'Launch Now' }));
  expect(await panel.findByText('Your Promo Is Live On This Page')).toBeTruthy();
  const sent = () =>
    mock.rpc.mock.calls
      .filter(([n, a]) => n === 'fn_club_promo_engine' && a.p_action)
      .map(([, a]) => a);
  expect(sent()[0]).toMatchObject({
    p_action: 'save',
    p_payload: [{ fund: 'union', kind: 'chip_drop', reward: 5 }],
  });
  expect(sent()[1]).toMatchObject({
    p_action: 'status',
    p_payload: { id: 'new1', status: 'live' },
  });
  fireEvent.click(panel.getByRole('button', { name: 'Auto Build A Week' }));
  await waitFor(() => expect(sent()).toHaveLength(3));
  expect(sent()[2].p_payload.length).toBeGreaterThan(4);
});

it('a promo that cannot be paid for is refused before it is sent', async () => {
  engine = { allowed: true, funds: { club: 900 }, campaigns: [], reviews: [], saved: [] };
  page();
  fireEvent.click(await screen.findByRole('button', { name: 'Owner Tools' }));
  const panel = within(screen.getByRole('region', { name: 'Promo Engine' }));
  fireEvent.click(panel.getByRole('button', { name: 'Midnight Drop' }));
  fireEvent.change(panel.getByLabelText('Chips Per Player'), { target: { value: '900' } });
  fireEvent.click(panel.getByRole('button', { name: 'Launch Now' }));
  expect(await panel.findByText('The Weekly Budget Must Cover One Reward')).toBeTruthy();
  expect(mock.rpc.mock.calls.some(([n, a]) => n === 'fn_club_promo_engine' && a.p_action)).toBe(
    false
  );
});
