import * as downloads from '../../src/utils/downloadCsv';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
const state = vi.hoisted(() => ({
  club: 'club-a',
  user: 'viewer-a',
  fail: false,
  hang: false,
  publicCalendar: false,
  spinGame: '',
  live: false,
  empty: false,
  reads: [] as Array<{ table: string; filters: Record<string, unknown>; signal?: AbortSignal }>,
  memberships: new Map<string, unknown>(),
}));
vi.mock('react-router-dom', async (original) => ({
  ...(await original<object>()),
  useParams: () => ({ clubId: state.club }),
}));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: state.user } }),
}));
vi.mock('../../src/hooks/usePlayerPreference', () => ({
  usePlayerPreference: (_key: string, initial: unknown) => React.useState(initial),
}));
vi.mock('../../src/utils/clubIdResolver', () => ({ resolveClubUUID: async (id: string) => id }));
// The link asks the create page's own question: a union's club opens no games itself.
vi.mock('../../src/services/GameAccessService', () => ({
  fetchGameCreationAccess: async (clubId: string) => {
    const member = (await state.memberships.get(clubId)) as { union_id: string } | undefined;
    return member
      ? { allowed: false, unionId: member.union_id, reason: 'union_only' }
      : { allowed: true, unionId: null, reason: 'ok' };
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/hooks/useTournamentRegistration', () => ({
  useTournamentRegistration: () => ({ register: vi.fn() }),
}));
vi.mock('../../src/hooks/useTournamentStageView', () => ({ useTournamentStageViews: () => ({}) }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { subscribeDebounced: () => () => {}, emit: vi.fn() },
}));
vi.mock('../../src/services/TournamentService', () => ({
  tournamentService: {},
  tournamentUnregisterSuccessText: () => '',
  TOURNAMENT_ARENA_EMBED: 'arena',
}));
vi.mock('../../src/services/diamondSpinCeilings', () => ({
  withDiamondSpinCeilings: async (rows: unknown) => rows,
}));
vi.mock('../../src/components/tournament/TournamentLobbyCard', () => ({
  default: ({ tournament, knownRegistration, viewerAction }: any) => (
    <div data-testid="event">
      {tournament.name}:{String(knownRegistration)}
      {viewerAction?.tableId}
    </div>
  ),
}));
vi.mock('../../src/components/rewards/RewardsSurfaceHeader', () => ({ default: () => null }));
vi.mock('../../src/components/club/ClubPageSection', () => ({
  ClubPageSection: ({ children, title }: any) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));
vi.mock('../../src/components/skeletons/CardSkeleton', () => ({
  CardSkeleton: () => <span>Loading</span>,
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const read = {
        table,
        filters: {} as Record<string, unknown>,
        signal: undefined as AbortSignal | undefined,
      };
      const builder: any = {};
      for (const name of ['select', 'order', 'limit', 'lte', 'gt', 'or', 'range'])
        builder[name] = () => builder;
      builder.eq = (key: string, value: unknown) => {
        read.filters[key] = value;
        return builder;
      };
      builder.is = builder.eq;
      builder.in = (key: string, value: unknown) => {
        read.filters[key] = value;
        return builder;
      };
      builder.abortSignal = (signal: AbortSignal) => {
        read.signal = signal;
        return builder;
      };
      const answer = () => {
        state.reads.push(read);
        if (table === 'union_clubs')
          return Promise.resolve(state.memberships.get(String(read.filters.club_id)) ?? null).then(
            (data) => ({ data, error: null })
          );
        if (state.live && table === 'table_seats')
          return Promise.resolve({
            data: [
              {
                table_id: 'table',
                seat_number: 4,
                tables: { name: 'Final', tournament_id: 'event' },
              },
            ],
            error: null,
          });
        if (state.live && table === 'tournament_players_public')
          return Promise.resolve({
            data: [
              { tournament_id: 'event', user_id: 'viewer-a', chips: 100 },
              { tournament_id: 'event', user_id: 'rival', chips: 200 },
              { tournament_id: 'event', user_id: 'equal', chips: 100 },
            ],
            count: 3,
            error: null,
          });
        if (table === 'tournament_players')
          return Promise.resolve({
            data:
              read.filters.user_id === 'viewer-a'
                ? [
                    {
                      tournament_id: 'event',
                      ...(state.live && { status: 'playing', table_id: 'table', chips: 90 }),
                    },
                  ]
                : [],
            error: null,
          });
        if (state.hang) return new Promise(() => {});
        if (state.fail) return Promise.resolve({ data: null, error: { message: 'Offline' } });
        const statuses = read.filters.status as string[];
        const data =
          !state.empty && statuses?.includes('REGISTERING') && read.filters.is_pinned !== true
            ? [
                {
                  id: 'event',
                  name: state.club,
                  club_id: state.club,
                  final_table_triggered: state.live,
                  status: state.live ? 'RUNNING' : 'REGISTERING',
                  format_contract: state.spinGame ? 'spin-v1' : 'mtt-v1',
                  game_type: state.spinGame || 'NLH',
                  start_time: state.publicCalendar
                    ? new Date(Date.now() + 3600000).toISOString()
                    : '2026-11-01T12:00:00Z',
                  is_private: state.publicCalendar ? false : undefined,
                  buy_in_amount: 10,
                  current_players: 3,
                },
              ]
            : [];
        return Promise.resolve({ data, error: null });
      };
      builder.then = (resolve: any, reject: any) => answer().then(resolve, reject);
      builder.maybeSingle = () => builder;
      return builder;
    },
  },
}));
import TournamentLobbyPage from '../../src/pages/tournament/TournamentLobbyPage';
const Page = () => (
  <MemoryRouter>
    <TournamentLobbyPage />
  </MemoryRouter>
);
async function settle() {
  await act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
}
beforeEach(() => {
  state.club = 'club-a';
  state.user = 'viewer-a';
  state.fail = false;
  state.hang = false;
  state.publicCalendar = false;
  state.spinGame = '';
  state.live = false;
  state.empty = false;
  state.reads = [];
  state.memberships.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
it('shows the real Spin game scene in the tournament list regardless of position', async () => {
  state.spinGame = 'PLO6';
  const { container } = render(<Page />);
  await settle();
  expect(container.querySelector('summary.lobby-row > strong')).toHaveAttribute(
    'data-board-scene',
    'spin-plo6'
  );
});
it('changes the registration batch when the viewer changes', async () => {
  const view = render(<Page />);
  await settle();
  expect(screen.getByTestId('event')).toHaveTextContent('club-a:true');
  const filters = screen.getByText(/^Search And Filters/).closest('summary')!;
  fireEvent.click(filters);
  expect(filters.closest('details')?.open).toBe(true);
  expect(screen.getByRole('link', { name: 'Tournament Reminders' })).toHaveAttribute(
    'href',
    '/settings?tab=notifications'
  );
  state.user = 'viewer-b';
  view.rerender(<Page />);
  await settle();
  expect(screen.getByTestId('event')).toHaveTextContent('club-a:false');
  expect(
    state.reads.some((r) => r.table === 'tournament_players' && r.filters.user_id === 'viewer-b')
  ).toBe(true);
});
it('does not render the old club when the new club read fails', async () => {
  const view = render(<Page />);
  await settle();
  state.club = 'club-b';
  state.fail = true;
  view.rerender(<Page />);
  await settle();
  expect(screen.queryByTestId('event')).toBeNull();
  expect(screen.getByText('Tournament List Unavailable')).toBeTruthy();
});
it('reports a failed board and retries explicitly', async () => {
  state.fail = true;
  render(<Page />);
  await settle();
  expect(screen.queryByText('Nothing Scheduled')).toBeNull();
  expect(screen.getByText('Tournament List Unavailable')).toBeTruthy();
  state.fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await settle();
  expect(screen.getByTestId('event')).toBeTruthy();
});
it('bounds an unanswered board and aborts its transport', async () => {
  vi.useFakeTimers();
  state.hang = true;
  render(<Page />);
  await settle();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(12001);
  });
  expect(screen.getByText('Tournament List Unavailable')).toBeTruthy();
  expect(state.reads.filter((r) => r.table === 'tournaments').every((r) => r.signal?.aborted)).toBe(
    true
  );
});
it('retires the prior club transport on navigation', async () => {
  state.hang = true;
  const view = render(<Page />);
  await settle();
  const reads = [...state.reads.filter((r) => r.table === 'tournaments')];
  state.club = 'club-b';
  state.hang = false;
  view.rerender(<Page />);
  await settle();
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every((r) => r.signal?.aborted)).toBe(true);
  expect(screen.getByTestId('event')).toHaveTextContent('club-b');
});

it('offers creation after moving from a union to a standalone empty club', async () => {
  state.empty = true;
  state.memberships.set('club-a', { union_id: 'union' });
  const view = render(<Page />);
  await settle();
  expect(screen.queryByText('Create Tournament')).toBeNull();
  state.club = 'club-b';
  view.rerender(<Page />);
  await settle();
  expect(screen.getByText('Create Tournament')).toBeTruthy();
});
it('ignores a former union membership reply after navigation', async () => {
  state.empty = true;
  let resolve!: (value: unknown) => void;
  state.memberships.set(
    'club-a',
    new Promise((done) => {
      resolve = done;
    })
  );
  const view = render(<Page />);
  await settle();
  state.club = 'club-b';
  view.rerender(<Page />);
  await settle();
  await act(async () => {
    resolve({ union_id: 'union' });
  });
  await settle();
  expect(screen.getByText('Create Tournament')).toBeTruthy();
});
it('keeps a confirmed empty board distinct from an unreadable one', async () => {
  state.empty = true;
  render(<Page />);
  await settle();
  expect(screen.getByText('Nothing Scheduled')).toBeTruthy();
  expect(screen.queryByText('Tournament List Unavailable')).toBeNull();
});

it('exports public calendar bytes with optional reminders and revokes the prior viewer handoff', async () => {
  state.publicCalendar = true;
  const handoff = vi.spyOn(downloads, 'downloadBlob').mockReturnValue(true);
  try {
    const view = render(<Page />);
    await settle();
    const card = screen.getByTestId('event').closest('details')!;
    expect(card.open).toBe(false);
    fireEvent.click(card.querySelector('summary')!);
    expect(card.open).toBe(true);
    fireEvent.click(screen.getByText('Add To Calendar'));
    fireEvent.click(screen.getByText('Download Calendar File'));
    fireEvent.click(screen.getByText('Include 15-Minute Reminder'));
    await settle();
    expect(handoff.mock.calls).toHaveLength(2);
    const [name, blob, guard] = handoff.mock.calls[0];
    expect(name).toBe('tournament-event.ics');
    expect(handoff.mock.calls[1][0]).toBe('tournament-event-reminder.ics');
    expect(blob.type).toBe('text/calendar;charset=utf-8');
    expect(await blob.text()).not.toContain('BEGIN:VALARM');
    expect(await handoff.mock.calls[1][1].text()).toContain('BEGIN:VALARM');
    expect(guard()).toBe(true);
    state.user = 'viewer-b';
    view.rerender(<Page />);
    await settle();
    expect(guard()).toBe(false);
  } finally {
    handoff.mockRestore();
  }
});
it('shows a personal competition rank, settled stack and occupied seat only for the current viewer', async () => {
  state.live = true;
  const view = render(<Page />);
  await settle();
  expect(screen.getByText('Chip Rank 2 · 3 Remaining')).toBeTruthy();
  expect(screen.getByText('Final Table').closest('[data-final-table]')).toBeTruthy();
  expect(screen.getByText('Final · Seat 4')).toBeTruthy();
  expect(screen.getByText('Stack 100')).toBeTruthy();
  expect(screen.getByTestId('event')).toHaveTextContent('true' + 'table');
  state.user = 'viewer-b';
  view.rerender(<Page />);
  await settle();
  expect(screen.queryByText(/Chip Rank|Seat 4|Stack 100/)).toBeNull();
  expect(state.reads.filter((r) => r.table === 'tournament_players_public')).toHaveLength(1);
});
