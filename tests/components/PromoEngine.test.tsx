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

it('puts the first deposit bonus above every other offer and claims it once per tap', async () => {
  page();
  const name = await screen.findByText('25% First Deposit Bonus');
  expect(screen.getAllByRole('region')[0].getAttribute('aria-label')).toBe('First Deposit Bonus');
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
    // The first deposit card leads every view (the Hybrid page) and is counted once, as Active.
    const lead = view === 'upcoming' || view === 'micro' ? ':not(.promo-card--hero)' : '';
    return drawn.container.querySelectorAll('.promo-card' + lead).length;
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
    expect(card.disabled).toBe(true);
    expect(card.className).toContain('promo-card--ahead');
  }
  expect(mine.dataset.action).toBe('Preview');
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
});

it('the owner launches a template in two taps and auto builds a week as drafts', async () => {
  engine = { allowed: true, funds: { union: 900 }, campaigns: [], reviews: [], saved: ['new1'] };
  page();
  const panel = within(await screen.findByRole('region', { name: 'Promo Engine' }));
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
  const panel = within(await screen.findByRole('region', { name: 'Promo Engine' }));
  fireEvent.click(panel.getByRole('button', { name: 'Midnight Drop' }));
  fireEvent.change(panel.getByLabelText('Chips Per Player'), { target: { value: '900' } });
  fireEvent.click(panel.getByRole('button', { name: 'Launch Now' }));
  expect(await panel.findByText('The Weekly Budget Must Cover One Reward')).toBeTruthy();
  expect(mock.rpc.mock.calls.some(([n, a]) => n === 'fn_club_promo_engine' && a.p_action)).toBe(
    false
  );
});
