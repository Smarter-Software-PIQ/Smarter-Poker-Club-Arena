import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  CollectionMilestone,
  CollectionStudio,
} from '../../src/components/member-rewards/CollectionStudio';
import {
  useRewardAppearance,
  notifyRewardAppearanceChanged,
  __resetRewardAppearanceCacheForTests,
} from '../../src/components/member-rewards/useRewardAppearance';
import type { Pilot } from '../../src/components/member-rewards/memberRewards';

const api = vi.hoisted(() => ({ read: vi.fn(), rpc: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }) },
    rpc: (_name: string, args: unknown) => ({ setHeader: () => api.rpc(args) }),
  },
}));
vi.mock('../../src/components/member-rewards/memberRewards', () => ({
  rewardsRpc: api.read,
  assetRoot: '/rewards/',
  readCatalog: async () => ({
    index: [
      { id: 'arena-ice', label: 'Ice Deck', art: 'ice' },
      { id: 'arena-steel', label: 'Steel Felt', art: 'felt' },
      { id: 'cosmetic-rivercrest', label: 'Crest', art: 'crest' },
      { id: 'cosmetic-m2701-badge', label: 'North Star Badge', art: 'm2701badge' },
    ],
  }),
}));
vi.mock('../../src/components/table/CardImage', () => ({ CARD_BACK_COMPACT_VERSION: 'test' }));
vi.mock('../../src/utils/mediaBase', () => ({ MEDIA_BASE: '/' }));

const studio = {
  month: ['cosmetic-rivercrest'],
  favorites: [],
  presets: {},
  features: {},
  credits: 0,
  exchange: [],
  history: [],
  slots: { 'arena-ice': 'deck', 'arena-steel': 'felt' },
  chest: null,
};
const pilot: Pilot = {
  program: 'daily_v1',
  lane: 'arena',
  date: '2026-12-30',
  resetAt: '2099-01-01T06:00:00Z',
  day: 7,
  slot: 7,
  chapter: 1,
  claimed: true,
  receipt: null,
  choices: [],
  owned: ['arena-ice'],
  history: [],
  recognition: [],
  entitlements: [
    {
      item: 'arena-steel',
      earnedOn: '2025-12-30',
      expiresAt: '2026-01-01T00:00:00Z',
      equippedAt: null,
      activateBy: null,
    },
  ],
};
beforeEach(() => {
  api.rpc.mockResolvedValue({ data: studio });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  __resetRewardAppearanceCacheForTests();
});

it('separates previews from activation and prevents expired equipment', async () => {
  render(
    <MemoryRouter initialEntries={['/bonuses?club=lake']}>
      <CollectionStudio member="me" pilot={pilot} onRefresh={vi.fn()} />
    </MemoryRouter>
  );
  fireEvent.click(await screen.findByRole('button', { name: /Ice Deck/ }));
  expect(screen.getByRole('link', { name: 'Find A Table' }).getAttribute('href')).toEqual(
    '/clubs/lake'
  );
  expect(api.read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Expired' }));
  fireEvent.click(screen.getByRole('button', { name: /Steel Felt/ }));
  expect(screen.queryByRole('button', { name: /^Equip( Trial)?$/ })).toBeNull();
});
it('sends the earned chest key and displays the server confirmed selection', async () => {
  api.rpc
    .mockResolvedValueOnce({
      data: {
        ...studio,
        chest: { key: 'day:37', day: 37, date: pilot.date, options: ['cosmetic-rivercrest'] },
      },
    })
    .mockResolvedValueOnce({ data: { ...studio, received: 'cosmetic-rivercrest' } });
  const refresh = vi.fn();
  render(
    <MemoryRouter>
      <CollectionMilestone member="me" pilot={pilot} onRefresh={refresh} />
    </MemoryRouter>
  );
  fireEvent.click(await screen.findByRole('button', { name: /Surprise Me/ }));
  expect(await screen.findByText('Received Crest')).toBeTruthy();
  expect(api.rpc).toHaveBeenLastCalledWith({
    p_action: 'choose',
    p_key: 'day:37',
    p_item: 'surprise',
  });
  expect(refresh).toHaveBeenCalledTimes(1);
});
it('rejects an account switch before issuing a request', async () => {
  render(
    <MemoryRouter>
      <CollectionStudio member="other" pilot={pilot} onRefresh={vi.fn()} />
    </MemoryRouter>
  );
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(api.rpc).not.toHaveBeenCalled();
});
it('invalidates the look even with no mounted appearance reader', async () => {
  api.read
    .mockResolvedValueOnce({
      program: 'daily_v1',
      equipped: [{ item: 'arena-ice', catalogSlot: 'deck' }],
    })
    .mockResolvedValueOnce({
      program: 'daily_v1',
      equipped: [{ item: 'arena-steel', catalogSlot: 'felt' }],
    });
  const first = renderHook(() => useRewardAppearance('me'));
  await waitFor(() => expect(first.result.current.deck).toBe('diamond-foil'));
  first.unmount();
  notifyRewardAppearanceChanged('me');
  const next = renderHook(() => useRewardAppearance('me'));
  await waitFor(() => expect(next.result.current.felt).toBe('arctic_white'));
  expect(next.result.current.deck).toBeUndefined();
});

it('names the month’s own set, and leaves the original rotation unnamed', async () => {
  api.rpc.mockResolvedValue({ data: { ...studio, month: ['cosmetic-m2701-badge'] } });
  const view = render(
    <MemoryRouter>
      <CollectionStudio member="me" pilot={pilot} onRefresh={() => undefined} />
    </MemoryRouter>
  );
  expect(await view.findByText(/^North Star Monthly Set/)).toBeTruthy();
  view.unmount();
  api.rpc.mockResolvedValue({ data: studio });
  render(
    <MemoryRouter>
      <CollectionStudio member="me" pilot={pilot} onRefresh={() => undefined} />
    </MemoryRouter>
  );
  expect(await screen.findByText(/^Monthly Set/)).toBeTruthy();
});
