// Generated SQL Results From Isolated PostgreSQL Test Accounts; No Production Member Data.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Gateway from '../../src/components/member-rewards/RewardGateway';
import { currentRewardAppearance } from '../../src/components/member-rewards/useRewardAppearance';
const fixture = JSON.parse(
  readFileSync(
    process.env.PAIRED_REWARD_SOURCE ||
      resolve(process.cwd(), 'tests/fixtures/dailyRewards.pg17.json'),
    'utf8'
  )
);
const catalog = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/rewards/daily-v2/catalog.json'), 'utf8')
);
const m = vi.hoisted(() => ({
  respond: vi.fn(),
  headers: vi.fn(),
  balance: vi.fn(),
  emit: vi.fn(),
}));
vi.mock('../../src/stores/useWalletStore', () => ({
  useWalletStore: { getState: () => ({ loadDiamonds: m.balance }) },
}));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: m.emit } }));
vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: (fn: (state: unknown) => unknown) => fn({ user: { id: 'native-test' } }),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: 'native-test' }, access_token: 'test-token' } },
      }),
    },
    rpc: (rpc: string, args: unknown) => ({
      setHeader: (key: string, value: string) => {
        m.headers(key, value);
        return Promise.resolve({ data: m.respond(rpc, args), error: null });
      },
    }),
  },
}));
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse(fixture.arenaEquip.equipped[0].equippedAt) + 10);
  m.respond.mockReset();
  m.balance.mockReset();
  m.emit.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(catalog))
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function mount(lane: 'arena' | 'missions', wallet = false) {
  return render(
    <MemoryRouter>
      <Gateway lane={lane} wallet={wallet} inline>
        <p>Legacy Program</p>
      </Gateway>
    </MemoryRouter>
  );
}
it('binds an actual claimed Cobalt entitlement to its actual approved equip response', async () => {
  m.respond.mockReturnValueOnce(fixture.arenaClaim).mockReturnValueOnce(fixture.arenaEquip);
  mount('arena');
  fireEvent.click(await screen.findByRole('button', { name: 'Inspect Cobalt Deck' }));
  fireEvent.click(screen.getByRole('button', { name: 'Equip For My View' }));
  expect(await screen.findByText('Equipped')).toBeTruthy();
  expect(m.headers).toHaveBeenCalledWith('Authorization', 'Bearer test-token');
  expect(m.respond.mock.calls[1][1]).toMatchObject({
    p_day: fixture.arenaClaim.date,
    p_lane: 'arena',
    p_action: 'equip',
    p_item: 'arena-cobalt',
  });
  expect(
    currentRewardAppearance(
      fixture.arenaEquip.equipped,
      Date.parse(fixture.arenaEquip.equipped[0].equippedAt) + 1
    ).deckImage
  ).toContain('cobaltdeck.webp');
});
it('shows the actual outside-source seal, answers the remaining objective and renders four credited Diamonds', async () => {
  m.respond
    .mockReturnValueOnce(fixture.missionAnswer)
    .mockReturnValueOnce(fixture.missionSettlement);
  mount('missions');
  expect(await screen.findByText('Verified In Trivia · Seal Only')).toBeTruthy();
  const task = fixture.missionAnswer.tasks.find((t: any) => !t.completed);
  fireEvent.click(screen.getByRole('button', { name: new RegExp(task.title) }));
  const box = screen.getByRole('region', { name: 'Mission Activity' });
  if (task.kind === 'note') {
    fireEvent.change(within(box).getByRole('textbox'), {
      target: { value: 'River Board Has Three Different Suits' },
    });
    fireEvent.click(within(box).getByRole('button', { name: 'Submit Observation' }));
  } else fireEvent.click(within(box).getByRole('button', { name: task.options[0] }));
  expect(await screen.findByText('Daily Mission Payout Recorded · 4 Diamonds')).toBeTruthy();
  expect(m.balance).toHaveBeenCalledWith('native-test', { force: true });
  expect(m.emit).toHaveBeenCalledTimes(1);
  // This response predates the reward terms: the client shows what the server sent and invents no limit.
  expect(screen.getByText('8 Left')).toBeTruthy();
  expect(screen.getByText('44 Left')).toBeTruthy();
  expect(m.respond.mock.calls[0][1]).toMatchObject({ p_action: 'sync' });
  expect(m.respond.mock.calls[1][1]).toMatchObject({
    p_action: 'answer',
    p_objective: task.index,
    p_day: fixture.missionAnswer.date,
  });
});
it('displays the original recorded eight-Diamond result and its outstanding spin ticket, without a write RPC', async () => {
  m.respond.mockReturnValueOnce(fixture.arenaClaim).mockReturnValueOnce(fixture.arenaArchive);
  mount('arena');
  fireEvent.click(await screen.findByRole('button', { name: 'Receipts' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open Historical Arena Rewards' }));
  expect(await screen.findByText('Originally Granted · 8 Diamonds')).toBeTruthy();
  expect(screen.getByText(/100 Diamond Entry · Available/)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Choose Club For Bonus Spin' })).toBeTruthy();
  expect(m.respond.mock.calls.map((x) => x[1].p_action)).toEqual(['status', 'legacy']);
});
it('keeps the Arena wallet a read-only mirror for the actual four-Diamond settlement', async () => {
  m.respond.mockReturnValue(fixture.missionSettlement);
  mount('missions', true);
  expect(await screen.findByText('Your 4 Daily Mission Diamonds Have Been Recorded.')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'View World Hub Passport' }).getAttribute('href')
  ).toContain('from=wallet');
  expect(m.respond.mock.calls.map((x) => x[1].p_action)).toEqual(['status']);
});

function unpaidMission(reason: string) {
  const state = structuredClone(fixture.missionSettlement);
  state.diamonds = 0;
  state.receipt.diamonds = 0;
  state.receipt.fundingReason = reason;
  state.receipt.items = state.receipt.items.filter((item: string) => item !== 'mission-diamonds');
  state.history = [state.receipt];
  return state;
}
it('retries a saved mission through the dated claim and refreshes the wallet once on success', async () => {
  m.respond
    .mockReturnValueOnce(unpaidMission('issuer_unavailable'))
    .mockReturnValue(fixture.missionSettlement);
  mount('missions');
  expect(await screen.findByText('Mission Progress Saved · Diamond Payout Pending')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry Diamond Payout' }));
  expect(await screen.findByText('Daily Mission Payout Recorded · 4 Diamonds')).toBeTruthy();
  expect(m.respond.mock.calls[1][1]).toMatchObject({
    p_action: 'claim',
    p_day: fixture.missionSettlement.date,
    p_lane: 'missions',
  });
  expect(screen.queryByRole('button', { name: 'Retry Diamond Payout' })).toBeNull();
  expect(m.emit).toHaveBeenCalledTimes(1);
  expect(m.balance).toHaveBeenCalledTimes(1);
});
it('shows the rolling limit without offering a payout retry', async () => {
  m.respond.mockReturnValue(unpaidMission('rolling_cap'));
  mount('missions');
  expect(
    await screen.findByText('Mission Progress Saved · Rolling Diamond Limit Reached')
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry Diamond Payout' })).toBeNull();
  expect(m.balance).not.toHaveBeenCalled();
});
it('keeps a pending payout read-only in the wallet', async () => {
  m.respond.mockReturnValue(unpaidMission('issuer_unavailable'));
  mount('missions', true);
  expect(await screen.findByText('Mission Progress Saved · Diamond Payout Pending')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry Diamond Payout' })).toBeNull();
  expect(m.respond.mock.calls.map((x) => x[1].p_action)).toEqual(['status']);
  expect(m.balance).not.toHaveBeenCalled();
});

it('refreshes a settled wallet only once when the board reconnects and retries a pending receipt', async () => {
  m.respond
    .mockReturnValueOnce(unpaidMission('issuer_unavailable'))
    .mockReturnValue(fixture.missionSettlement);
  // A visible tab's online subscription is installed by a passive effect.
  // Wait for each subscription before emitting the corresponding browser event.
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const subscribe = vi.spyOn(window, 'addEventListener');
  const onlineSubscriptions = () =>
    subscribe.mock.calls.filter(([type]) => type === 'online').length;
  mount('missions');
  await screen.findByRole('button', { name: 'Retry Diamond Payout' });
  await waitFor(() => expect(onlineSubscriptions()).toBeGreaterThan(0));
  const beforeReconnect = onlineSubscriptions();
  fireEvent(window, new Event('online'));
  await screen.findByText('Daily Mission Payout Recorded · 4 Diamonds');
  await waitFor(() => expect(onlineSubscriptions()).toBeGreaterThan(beforeReconnect));
  fireEvent(window, new Event('online'));
  await waitFor(() =>
    expect(m.respond.mock.calls.map((x) => x[1].p_action)).toEqual(['sync', 'sync', 'sync'])
  );
  expect(m.balance).toHaveBeenCalledTimes(1);
  expect(m.emit).toHaveBeenCalledTimes(1);
});
it('shows yesterday’s pending receipt in history without offering a claim for the previous date', async () => {
  const today = structuredClone(fixture.missionAnswer);
  const yesterday = unpaidMission('issuer_unavailable').receipt;
  yesterday.date = '2026-01-01';
  today.history = [yesterday];
  m.respond.mockReturnValue(today);
  mount('missions');
  fireEvent.click(await screen.findByRole('button', { name: 'Receipts' }));
  expect(await screen.findByText('Mission Progress Saved · Diamond Payout Pending')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry Diamond Payout' })).toBeNull();
});
// Reward terms (migration 20261223045500): every amount and limit on these surfaces is the server's.
it('shows the weekly check-in day and its amount, then the recorded check-in Diamonds', async () => {
  m.respond
    .mockReturnValueOnce(fixture.termsArenaOffer)
    .mockReturnValueOnce(fixture.termsArenaClaim);
  mount('arena');
  expect(await screen.findByText('Day 7 Of 7 · Check-In Pays 40 Diamonds')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /^Claim / }));
  expect(await screen.findByText('Check-In Diamonds Recorded · 40 Diamonds')).toBeTruthy();
  expect(m.respond.mock.calls[1][1]).toMatchObject({ p_lane: 'arena', p_action: 'claim' });
  expect(m.balance).toHaveBeenCalledWith('native-test', { force: true });
});
it('shows the mission amount and the member limits the terms carry', async () => {
  m.respond.mockReturnValueOnce(fixture.termsMissionOffer);
  mount('missions');
  expect(await screen.findByText('Eligible Mission Payout · 5 Diamonds')).toBeTruthy();
  const limits = within(screen.getByLabelText('Mission Funding Limits'));
  expect(limits.getByText('Today')).toBeTruthy();
  expect(limits.getByText('20 Of 60 Left')).toBeTruthy();
  expect(limits.getByText('Rolling 30 Days')).toBeTruthy();
  expect(limits.getByText('560 Of 600 Left')).toBeTruthy();
  expect(limits.queryByText('Rolling 7 Days')).toBeNull();
});
it('records the mission payout at the amount the server paid', async () => {
  m.respond.mockReturnValueOnce(fixture.termsMissionSettlement);
  mount('missions');
  expect(await screen.findByText('Daily Mission Payout Recorded · 5 Diamonds')).toBeTruthy();
  expect(screen.getByText('15 Of 60 Left')).toBeTruthy();
  expect(screen.getByText('555 Of 600 Left')).toBeTruthy();
});
it('renders a VIP member from the same fields, with no amount of its own', async () => {
  const vip = structuredClone(fixture.termsMissionOffer);
  vip.terms = {
    ...vip.terms,
    vip: true,
    mission: 10,
    offer: 10,
    dailyLimit: 120,
    window30Limit: 1200,
    remainingToday: 40,
  };
  vip.remaining30 = 1120;
  m.respond.mockReturnValueOnce(vip);
  mount('missions');
  expect(await screen.findByText('Eligible Mission Payout · 10 Diamonds')).toBeTruthy();
  expect(screen.getByText('40 Of 120 Left')).toBeTruthy();
  expect(screen.getByText('1,120 Of 1,200 Left')).toBeTruthy();
});
const shield = {
  price: 25,
  canBuy: false,
  reason: null,
  covers: null,
  availableOn: null,
  automatic: false,
  held: false,
  willProtect: null,
  dates: [],
};
it('sells a streak shield at the price the server sent, and shows the date it protected', async () => {
  const offer = structuredClone(fixture.termsArenaOffer);
  offer.protection = { ...shield, canBuy: true, covers: '2026-12-21' };
  const bought = structuredClone(offer);
  bought.protection = {
    ...shield,
    reason: 'protected_recently',
    availableOn: '2026-12-28',
    dates: [{ date: '2026-12-21', source: 'shield' }],
  };
  // The first answer is lost on the way; the second press asks about the same purchase.
  m.respond
    .mockReturnValueOnce(offer)
    .mockImplementationOnce(() => {
      throw new Error('Offline');
    })
    .mockReturnValueOnce(bought);
  mount('arena');
  const button = await screen.findByRole('button', { name: 'Protect My Streak, 25 Diamonds' });
  expect(
    screen.getByText('You Missed December 21. Protect It Before You Check In Today.')
  ).toBeTruthy();
  fireEvent.click(button);
  expect(m.respond.mock.calls.filter(([name]) => name === 'fn_protect_my_streak')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Spend 25 Diamonds On Shield' }));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'Protect My Streak, 25 Diamonds' }));
  fireEvent.click(screen.getByRole('button', { name: 'Spend 25 Diamonds On Shield' }));
  expect(await screen.findByText('December 21 · Protected')).toBeTruthy();
  expect(screen.getByText('Next Streak Shield Available December 28')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Protect My Streak/ })).toBeNull();
  const buys = m.respond.mock.calls.filter(([name]) => name === 'fn_protect_my_streak');
  expect(buys).toHaveLength(2);
  expect(buys[0][1].p_request_id).toBe(buys[1][1].p_request_id);
});
it('shows no streak protection until the reward terms have it', async () => {
  const off = structuredClone(fixture.termsArenaOffer);
  off.protection = null;
  m.respond.mockReturnValueOnce(off);
  mount('arena');
  await screen.findByText(/Check-In Pays/);
  expect(screen.queryByText(/Shield|Protected|Protect My Streak/)).toBeNull();
});
it('spells no reward amount or limit in the client source', () => {
  for (const file of ['MemberRewardCard.tsx', 'memberRewards.ts', 'RewardGateway.tsx']) {
    const source = readFileSync(
      resolve(process.cwd(), 'src/components/member-rewards', file),
      'utf8'
    );
    expect(source, file).not.toMatch(/\b\d+ Diamonds?\b|Of \d+ Left/);
  }
  expect(JSON.stringify(catalog)).not.toMatch(/4 Diamonds|4 \/ 12 \/ 48/);
});
