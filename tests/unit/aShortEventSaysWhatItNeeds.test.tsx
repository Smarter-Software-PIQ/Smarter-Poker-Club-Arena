import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { TournamentTabProps } from '../../src/components/tournament/details/types';

const fixture = vi.hoisted(() => ({ rpc: vi.fn(), reportError: vi.fn() }));
vi.mock('../../src/services/GameServerAPI', () => ({ getServerStatus: vi.fn(async () => null) }));
vi.mock('../../src/services/EngineStateClient', () => ({
  engineChannelClient: { onStatusChange: () => () => {} },
}));
vi.mock('../../src/services/RealtimeChannelService', () => ({
  realtimeChannelService: {
    subscribeToTournament: () => () => {},
    subscribeToLobby: () => () => {},
  },
}));
vi.mock('../../src/utils/serverClock', () => ({ serverNow: () => Date.now() }));
vi.mock('../../src/components/tournament/details/useSatellites', () => ({
  useSatellites: () => ({
    cards: [],
    registration: {},
    loading: false,
    error: null,
    retry: vi.fn(),
  }),
}));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: () => {},
}));
vi.mock('../../src/components/tournament/details/useDownlineIds', () => ({
  useDownlineIds: () => ({ downlineIds: new Set(), carriesDownline: false }),
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => ({ info: vi.fn() }) }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: fixture.reportError }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (name: string, args: unknown) => ({ abortSignal: () => fixture.rpc(name, args) }),
    from: () => {
      const chain: any = {
        then: (yes: any) => Promise.resolve({ data: [], error: null }).then(yes),
      };
      for (const m of ['select', 'eq', 'in', 'order', 'limit', 'abortSignal', 'maybeSingle'])
        chain[m] = () => chain;
      return chain;
    },
  },
}));
vi.mock('../../src/services/MysteryBountyService', () => ({
  activationStatusLine: () => '',
  formatCents: String,
  topBountyCents: () => 0,
}));
vi.mock('../../src/components/tournament/RegistrationApprovalsPanel', () => ({
  default: () => null,
}));
vi.mock('../../src/components/tournament/TournamentDealReview', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/TournamentLobbyCard', () => ({ default: () => null }));
vi.mock('../../src/components/tournament/HandForHandBanner', () => ({
  HandForHandBanner: () => null,
}));

import DetailOverviewTab from '../../src/components/tournament/details/DetailOverviewTab';

/** What the start countdown says about an event short of its field (2026-12-30). */
const START = Date.parse('2026-12-30T21:15:00.000Z');
const REFUND = '2026-12-30T21:45:00+00:00';
const refundTime = new Date(REFUND).toLocaleTimeString('en-US', {
  hour: 'numeric',
  minute: '2-digit',
});

function props(entered = 2, overrides: Record<string, unknown> = {}): TournamentTabProps {
  return {
    tournament: {
      id: 'event',
      name: 'Daily',
      status: 'REGISTERING',
      tournament_type: 'MTT',
      variant: 'nlh',
      format_contract: 'mtt-v2',
      max_players: null,
      min_players: 3,
      start_time: new Date(START).toISOString(),
      starting_chips: 10000,
      buy_in_amount: 18,
      buy_in_fee: 2,
      game_type: 'nlh',
      prize_pool: 0,
      arena: { id: 'club', asset: 'chips', is_platform: false, union_id: null },
      ...overrides,
    } as unknown as TournamentTabProps['tournament'],
    entries: Array.from({ length: entered }, (_, i) => ({
      id: `e${i}`,
      user_id: `u${i}`,
      username: `Player ${i}`,
      status: 'registered',
      chips: 10000,
    })) as unknown as TournamentTabProps['entries'],
    tables: [],
    blindLevels: [],
    isRegistered: false,
  };
}
const page = (p: TournamentTabProps) => (
  <MemoryRouter>
    <DetailOverviewTab {...p} />
  </MemoryRouter>
);
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const said = (c: HTMLElement) => c.querySelector('.dov-short')?.textContent ?? null;
const asks = () => fixture.rpc.mock.calls.filter(([n]) => n === 'fn_ca_short_event_notice').length;
const answer = (row: unknown, error: unknown = null) =>
  fixture.rpc.mockImplementation(async (name: string) =>
    name === 'fn_ca_short_event_notice'
      ? { data: row ? [row] : [], error }
      : { data: null, error: null }
  );

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START + 60_000);
  fixture.rpc.mockReset();
  fixture.reportError.mockReset();
  answer({ players_needed: 1, refund_at: REFUND });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('a short scheduled event says what it needs', () => {
  it('says how many more players, and when everyone is refunded', async () => {
    const { container } = render(page(props()));
    await settle();
    expect(said(container)).toBe(
      `Needs 1 More Player To StartEveryone Is Refunded In Full At ${refundTime} If It Does Not Fill`
    );
    expect(container.querySelector('.dov-short button, .dov-short a')).toBeNull();
  });

  it('says nothing about a refund when no time comes back, or once it has passed', async () => {
    answer({ players_needed: 2, refund_at: null });
    const { container, unmount } = render(page(props(1)));
    await settle();
    expect(said(container)).toBe('Needs 2 More Players To Start');
    unmount();
    answer({ players_needed: 1, refund_at: REFUND });
    vi.setSystemTime(Date.parse(REFUND) + 1000);
    const late = render(page(props()));
    await settle();
    expect(said(late.container)).toBe('Needs 1 More Player To Start');
  });

  it.each([
    ['filled', 3, {}],
    ['started', 2, { status: 'RUNNING' }],
    ['cancelled', 2, { status: 'CANCELLED' }],
    ['more than ten minutes away', 2, { start_time: new Date(START + 720_000).toISOString() }],
  ])('asks nothing and says nothing when the event is %s', async (_n, entered, overrides) => {
    const { container } = render(page(props(entered, overrides)));
    await settle();
    expect(asks()).toBe(0);
    expect(said(container)).toBeNull();
  });

  it('drops the line the moment the field fills', async () => {
    const { container, rerender } = render(page(props()));
    await settle();
    expect(said(container)).not.toBeNull();
    rerender(page(props(3)));
    expect(said(container)).toBeNull();
  });

  it('says nothing on a failed read, and reports an outage once', async () => {
    answer(null, { message: 'down' });
    const { container, rerender } = render(page(props()));
    await settle();
    expect(said(container)).toBeNull();
    vi.setSystemTime(START + 120_000);
    rerender(page(props()));
    await settle();
    expect(asks()).toBe(2);
    expect(said(container)).toBeNull();
    expect(fixture.reportError).toHaveBeenCalledTimes(1);
  });

  it('asks only when the screen refreshes, and not on every fast refresh', async () => {
    const { rerender } = render(page(props()));
    await settle();
    await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
    expect(asks(), 'no timer of its own').toBe(1);
    for (let i = 0; i < 5; i++) {
      rerender(page(props()));
      await settle();
    }
    expect(asks()).toBe(2);
  });
});
