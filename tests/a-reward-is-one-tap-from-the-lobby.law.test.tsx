// On December 30, 2026, 69 club members opened World Hub and were paid nothing, because their
// check-in is claimed in Club Arena. Only 14 of them had ever done so. The lobby shows the door.
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Catalog, Pilot } from '../src/components/member-rewards/memberRewards';

const me = 'a1234567-1234-1234-1234-123456789123';
const mock = vi.hoisted(() => ({
  rewards: vi.fn(),
  rpc: vi.fn(),
  vip: vi.fn(),
  tables: {} as Record<string, { data: unknown; error: unknown }>,
  wallet: { diamonds: 60, _diamondsUserId: '', _diamondsAt: 0, loadDiamonds: vi.fn() },
}));
const catalog: Catalog = JSON.parse(readFileSync('public/rewards/daily-v2/catalog.json', 'utf8'));
vi.mock('../src/stores/useUserStore', () => ({
  useUserStore: (select: (s: unknown) => unknown) => select({ user: { id: me } }),
}));
vi.mock('../src/stores/useWalletStore', () => ({
  useWalletStore: { getState: () => mock.wallet },
}));
vi.mock('../src/services/vipEntitlement', () => ({ readVipEntitlement: mock.vip }));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: me }, access_token: 't' } },
        error: null,
      }),
    },
    rpc: (name: string, args: unknown) => {
      const answer = Promise.resolve(mock.rpc(name, args));
      return Object.assign(answer, { setHeader: () => answer });
    },
    from: (table: string) => {
      const answer = Promise.resolve(mock.tables[table]);
      const query = Object.assign(answer, {
        select: () => query,
        eq: () => query,
        like: () => query,
      });
      return query;
    },
  },
}));
vi.mock('../src/components/member-rewards/memberRewards', async (original) => ({
  ...(await original<typeof import('../src/components/member-rewards/memberRewards')>()),
  rewardsRpc: (...args: unknown[]) => mock.rewards(...args),
  readCatalog: async () => catalog,
}));
import LobbyRewardReady from '../src/components/member-rewards/LobbyRewardReady';
import RewardGateway from '../src/components/member-rewards/RewardGateway';
import { goalLine } from '../src/components/member-rewards/diamondGoal';
import { canWear } from '../src/components/member-rewards/wornRewardState';
import { InTabLobbyContext, type InTabLobbyNav } from '../src/context/InTabLobbyContext';

const open = {
  program: 'daily_v1',
  lane: 'arena',
  date: '2026-12-30',
  resetAt: '2099-01-01T06:00:00Z',
  day: 2,
  chapter: 1,
  slot: 2,
  eligible: true,
  claimed: false,
  funded: true,
  receipt: null,
  choices: ['cosmetic-crownframe'],
  owned: [],
  history: [],
  recognition: [],
  calendar: { slot: 2, streak: 2, items: ['cosmetic-crownframe', 'cosmetic-crownframe'] },
  terms: { offer: 10, streakDay: 2, ladder: [5, 10], checkIn: null },
} as unknown as Pilot;
const receipt = { date: open.date, day: 2, items: ['cosmetic-crownframe'], diamonds: 10 };
const claimed = {
  ...open,
  claimed: true,
  receipt,
  owned: ['cosmetic-crownframe'],
  history: [receipt],
  equipped: [],
} as Pilot;
const prices = [
  { feature: 'card_back_neon', diamond_cost: 75 },
  { feature: 'card_back_diamond', diamond_cost: 100 },
];
const summary = (prefs: object) => ({
  data: {
    level: 1,
    xp: 0,
    badges: [],
    stats: { month: 0, diamonds: 0, missions: 0, best: 0, checkins: 0, trophies: 0 },
    prefs,
  },
  error: null,
});
let prefs: Record<string, unknown> = {};
const saved = () =>
  mock.rpc.mock.calls
    .filter(([name, args]) => name === 'sp_reward_center_v1' && args.p_action === 'save')
    .map(([, args]) => args.p_input);

beforeEach(() => {
  prefs = {};
  mock.rewards.mockReset();
  mock.rpc.mockReset();
  mock.rpc.mockImplementation((name: string, args: { p_action: string; p_input: never }) => {
    if (name !== 'sp_reward_center_v1') return { data: null, error: { message: 'off' } };
    const input = args.p_input as { key?: string; value?: unknown };
    if (args.p_action === 'save' && input.key) prefs = { ...prefs, [input.key]: input.value };
    return summary(prefs);
  });
  mock.vip.mockReset().mockResolvedValue({ isMember: false });
  mock.wallet = {
    diamonds: 60,
    _diamondsUserId: me,
    _diamondsAt: Date.now(),
    loadDiamonds: vi.fn().mockResolvedValue(undefined),
  };
  mock.tables = {
    feature_pricing: { data: prices, error: null },
    feature_purchases: { data: [], error: null },
    theme_asset_unlocks: { data: [], error: null },
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const lobby = (inTab: InTabLobbyNav | null = null) =>
  render(
    <MemoryRouter>
      <InTabLobbyContext.Provider value={inTab}>
        <LobbyRewardReady clubId="25450" userId={me} />
      </InTabLobbyContext.Provider>
    </MemoryRouter>
  );
async function visit(state: unknown, inTab: InTabLobbyNav | null = null) {
  vi.useFakeTimers();
  if (state instanceof Error) mock.rewards.mockRejectedValue(state);
  else mock.rewards.mockResolvedValue(state);
  const view = lobby(inTab);
  await act(() => vi.advanceTimersByTimeAsync(1600));
  return view;
}
const page = () =>
  render(
    <MemoryRouter>
      <RewardGateway lane="arena" inline>
        <span>Existing Program</span>
      </RewardGateway>
    </MemoryRouter>
  );

describe('a reward is one tap from the lobby', () => {
  it('opens this club’s check-in with one read, and only while it is unclaimed', async () => {
    const view = await visit(open);
    const door = screen.getByTestId('club-lobby-reward-ready');
    expect(door.getAttribute('href')).toBe('/bonuses?club=25450');
    expect(door.textContent).toContain('10 Diamonds And An Item');
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(mock.rewards.mock.calls).toEqual([[me, 'arena']]);
    view.unmount();
    vi.useRealTimers();
    await visit(claimed);
    expect(screen.queryByTestId('club-lobby-reward-ready')).toBeNull();
  });
  it.each([
    ['not eligible', { ...open, eligible: false }],
    ['eligibility unknown', { ...open, eligible: undefined }],
    ['another program', { program: 'legacy' }],
    ['a failed read', new Error('offline')],
  ])('says nothing when %s', async (_name, state) => {
    await visit(state);
    expect(screen.queryByTestId('club-lobby-reward-ready')).toBeNull();
  });
  it('promises no Diamonds the server would not pay', async () => {
    await visit({ ...open, funded: false });
    expect(screen.getByTestId('club-lobby-reward-ready').textContent).not.toContain('Diamond');
  });
  it('never asks from the lobby that opens beside live tables', async () => {
    await visit(open, { openTournament: () => true, openHub: () => true, goBack: () => {} });
    expect(mock.rewards).not.toHaveBeenCalled();
    expect(screen.queryByTestId('club-lobby-reward-ready')).toBeNull();
  });
  it('is mounted in the club lobby and nowhere on a table', () => {
    expect(readFileSync('src/pages/ClubHomePage.tsx', 'utf8')).toMatch(
      /!isAutomaticArena && \(?\s*<LobbyRewardReady clubId=\{club\.id\}/
    );
    for (const table of ['TablePage', 'MultiTablePage'])
      expect(readFileSync(`src/pages/${table}.tsx`, 'utf8')).not.toContain('LobbyRewardReady');
  });
});
describe('a claimed reward can be used at once', () => {
  it('wears the item just earned with the existing equip action', async () => {
    mock.rewards.mockResolvedValueOnce(claimed).mockResolvedValueOnce({
      ...claimed,
      equipped: [
        { item: 'cosmetic-crownframe', catalogSlot: 'frame', equippedAt: '', expiresAt: null },
      ],
    });
    page();
    fireEvent.click(await screen.findByRole('button', { name: /^Wear It Now/ }));
    expect(await screen.findByText(/^Now Wearing /)).toBeTruthy();
    expect(mock.rewards).toHaveBeenLastCalledWith(me, 'arena', 'equip', {
      p_day: open.date,
      p_item: 'cosmetic-crownframe',
    });
  });
  it('offers it only for what this app draws', () => {
    // smarter_private.daily_v1_item_slot, read December 30, 2026, without the World Hub shelf.
    const slots =
      'arena-midnight arena-blue arena-cobalt arena-ice cosmetic-midnightdeck cosmetic-bluesteeldeck ' +
      'arena-steel arena-carbon arena-royal arena-sapphire arena-layout arena-board ' +
      'cosmetic-profilepin cosmetic-positionpin cosmetic-positioncover cosmetic-replaycover ' +
      'cosmetic-rivercrest cosmetic-crownframe';
    expect(
      catalog.index
        // The monthly pieces have their own law: each-month-has-its-own-set.law.test.tsx.
        .filter((row) => row.kind !== 'Monthly Cosmetic')
        .map((row) => row.id)
        .filter(canWear)
        .sort()
    ).toEqual(slots.split(' ').sort());
  });
  it('hides the offer before the claim', async () => {
    mock.rewards.mockResolvedValue(open);
    page();
    expect(await screen.findByRole('button', { name: 'Claim Today’s Reward' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Wear It Now/ })).toBeNull();
    expect(screen.queryByText(/Card Back/)).toBeNull();
    expect(screen.queryByRole('group', { name: 'Profile Sharing' })).toBeNull();
  });
});
describe('the Diamond line is true or absent', () => {
  it('names the cheapest unowned card back at the server price', async () => {
    mock.rewards.mockResolvedValue(claimed);
    page();
    expect(
      await screen.findByText('You Are 15 Diamonds Away From The Deco Fan Card Back')
    ).toBeTruthy();
    expect(goalLine(60, prices, ['neon'])).toContain('40 Diamonds Away From The Plum Paisley');
    expect(goalLine(75, prices, [])).toBe(
      'You Have Enough For The Deco Fan Card Back · 75 Diamonds'
    );
  });
  it('never falls back to a price written in the app', () => {
    expect(goalLine(60, [], [])).toBeNull();
    expect(goalLine(Number.NaN, prices, [])).toBeNull();
  });
  it.each([
    ['prices unread', () => (mock.tables.feature_pricing = { data: null, error: {} })],
    ['purchases unread', () => (mock.tables.feature_purchases = { data: null, error: {} })],
    ['a stale balance', () => (mock.wallet._diamondsAt = 1)],
    ['another account’s balance', () => (mock.wallet._diamondsUserId = 'x')],
    ['VIP, who already has them', () => mock.vip.mockResolvedValue({ isMember: true })],
    ['membership unread', () => mock.vip.mockRejectedValue(new Error('offline'))],
  ])('prints nothing with %s', async (_name, arrange) => {
    arrange();
    mock.rewards.mockResolvedValue(claimed);
    page();
    await screen.findByRole('button', { name: /^Wear It Now/ });
    await waitFor(() => expect(mock.vip).toHaveBeenCalled());
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(screen.queryByText(/Card Back$|Card Back ·/)).toBeNull();
  });
});
describe('profile sharing is asked once and stays private until yes', () => {
  it.each([
    ['Show Them', true],
    ['Keep Private', false],
  ])('%s is saved to the account and not asked again', async (label, value) => {
    mock.rewards.mockResolvedValue(claimed);
    const view = page();
    const button = await screen.findByRole('button', { name: label });
    expect(saved()).toEqual([]);
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Profile Sharing' })).toBeNull()
    );
    expect(saved()).toEqual([{ key: 'public', value }]);
    view.unmount();
    page();
    await screen.findByLabelText('Rewards Center');
    expect(screen.queryByRole('group', { name: 'Profile Sharing' })).toBeNull();
  });
});
