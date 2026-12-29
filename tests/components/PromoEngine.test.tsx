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
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: mock.emit } }));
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
  clearClubPromoReady();
  campaigns = [task, soon, deposit];
  engine = { allowed: false };
  claim = () => ({ data: { state: 'claimed', paid: true, amount: 50 } });
  mock.emit.mockReset();
  mock.rpc.mockReset();
  mock.rpc.mockImplementation(async (name: string) => {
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

it('a first deposit is a text to the host, already written', async () => {
  campaigns = [{ ...deposit, state: 'deposit', amount: 0, contact_phone: '+17085550100' }];
  page();
  const card = (await screen.findByText('25% First Deposit Bonus')).closest('a')!;
  expect(card.dataset.action).toBe('Text Now');
  expect(card.textContent).toContain('Text 708-555-0100 To Make Your First Deposit');
  const href = decodeURIComponent(card.getAttribute('href')!);
  expect(href.startsWith('sms:+17085550100?body=Hi, I Would Like To Make My First Deposit')).toBe(
    true
  );
  expect(href).toContain('25% First Deposit Bonus');
  expect(mock.rpc.mock.calls.some(([name]) => name === 'fn_club_promo_deposit_request')).toBe(
    false
  );
  mock.rpc.mockResolvedValueOnce({ data: { recorded: true, notified: true } });
  fireEvent.click(screen.getByRole('button', { name: 'Request Bonus In Messenger' }));
  expect(await screen.findByText(/Couldn’t confirm delivery/)).toBeTruthy();
  mock.rpc.mockResolvedValueOnce({ data: { recorded: true, messaged: true, notified: false } });
  fireEvent.click(screen.getByRole('button', { name: 'Retry Bonus Request' }));
  expect(mock.rpc).toHaveBeenCalledWith('fn_club_promo_deposit_request', {
    p_club_id: 'club',
    p_campaign_id: 'dep',
  });
  expect((await screen.findByText('Request Sent In Messenger')).hasAttribute('disabled')).toBe(
    true
  );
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
    await screen.findByText('The Bonus Is On. Your Downline Can Text You To Deposit')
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
