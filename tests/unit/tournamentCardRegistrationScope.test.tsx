import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  user: { id: 'viewer-a' } as { id: string } | null,
  read: vi.fn(),
  navigate: vi.fn(),
  signals: [] as AbortSignal[],
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: mocks.user }) }));
vi.mock('../../src/context/InTabLobbyContext', () => ({ useAppNavigate: () => mocks.navigate }));
vi.mock('../../src/components/lobby/game-cards/useTournamentCardText', () => ({
  useSatelliteDestination: () => null,
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => {
      const filters: Record<string, string> = {};
      const b: any = {
        select: () => b,
        eq: (k: string, v: string) => {
          filters[k] = v;
          return b;
        },
        abortSignal: (signal: AbortSignal) => {
          mocks.signals.push(signal);
          return b;
        },
        maybeSingle: () => mocks.read(filters),
      };
      return b;
    },
  },
}));
import TournamentLobbyCard from '../../src/components/tournament/TournamentLobbyCard';
const event = {
  id: 'event',
  name: 'Event',
  type: 'mtt' as const,
  format_contract: 'mtt-v2',
  buyIn: 10,
  prizePool: 100,
  maxPlayers: 100,
  registeredPlayers: 10,
  status: 'registering' as const,
  blindStructure: '5m',
};
beforeEach(() => {
  mocks.user = { id: 'viewer-a' };
  mocks.read.mockReset();
  mocks.navigate.mockReset();
  mocks.signals = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
function deferred() {
  let resolve!: (v: any) => void;
  const promise = new Promise<any>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
it('reads registration when the viewer hydrates after the card mounts', async () => {
  mocks.user = null;
  mocks.read.mockResolvedValue({ data: { id: 'entry' }, error: null });
  const { rerender } = render(<TournamentLobbyCard tournament={event} />);
  mocks.user = { id: 'viewer-a' };
  rerender(<TournamentLobbyCard tournament={{ ...event }} />);
  await waitFor(() =>
    expect(mocks.read).toHaveBeenCalledWith({ tournament_id: 'event', user_id: 'viewer-a' })
  );
  expect(await screen.findByRole('button', { name: 'Unregister' })).toBeInTheDocument();
});
it('ignores an earlier lookup after the parent supplies confirmed registration', async () => {
  const old = deferred();
  mocks.read.mockReturnValue(old.promise);
  const { rerender } = render(<TournamentLobbyCard tournament={event} />);
  rerender(<TournamentLobbyCard tournament={event} knownRegistration />);
  await screen.findByRole('button', { name: 'Unregister' });
  await act(async () => old.resolve({ data: null, error: null }));
  expect(screen.getByRole('button', { name: 'Unregister' })).toBeInTheDocument();
});
it('cannot show the previous tournament registration on the next event', async () => {
  const old = deferred();
  mocks.read.mockImplementation((f) =>
    f.tournament_id === 'event' ? old.promise : Promise.resolve({ data: null, error: null })
  );
  const { rerender } = render(<TournamentLobbyCard tournament={event} />);
  await act(async () => {
    await Promise.resolve();
  });
  rerender(<TournamentLobbyCard tournament={{ ...event, id: 'next' }} />);
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
  await act(async () => old.resolve({ data: { id: 'old-entry' }, error: null }));
  expect(screen.queryByRole('button', { name: 'Unregister' })).not.toBeInTheDocument();
});

it('releases the busy action after an unanswered post-action read without repeating registration', async () => {
  vi.useFakeTimers();
  const pending = deferred();
  mocks.read.mockReturnValue(pending.promise);
  const onRegister = vi.fn(async () => {});
  const view = render(
    <TournamentLobbyCard tournament={event} knownRegistration={false} onRegister={onRegister} />
  );
  fireEvent.click(screen.getByRole('button', { name: /^Register \(/ }));
  await act(async () => {
    await Promise.resolve();
  });
  expect(onRegister).toHaveBeenCalledTimes(1);
  expect(mocks.read).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(12_001);
  });
  expect(screen.getByRole('button', { name: 'Entry Status Unavailable' })).toBeDisabled();
  view.rerender(
    <TournamentLobbyCard tournament={event} knownRegistration onRegister={onRegister} />
  );
  view.rerender(
    <TournamentLobbyCard tournament={event} knownRegistration={false} onRegister={onRegister} />
  );
  expect(screen.getByRole('button', { name: /^Register \(/ })).toBeEnabled();
  expect(mocks.signals[0]?.aborted).toBe(true);
  await act(async () => pending.resolve({ data: { id: 'late-entry' }, error: null }));
  expect(screen.getByRole('button', { name: /^Register \(/ })).toBeEnabled();
  expect(onRegister).toHaveBeenCalledTimes(1);
  expect(mocks.read).toHaveBeenCalledTimes(1);
});
it('bounds an initial unanswered registration read and ignores its late success', async () => {
  vi.useFakeTimers();
  const pending = deferred();
  mocks.read.mockReturnValue(pending.promise);
  const onRegister = vi.fn();
  render(<TournamentLobbyCard tournament={event} onRegister={onRegister} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(12_001);
  });
  expect(mocks.signals[0]?.aborted).toBe(true);
  expect(screen.getByRole('button', { name: 'Entry Status Unavailable' })).toBeDisabled();
  await act(async () => pending.resolve({ data: { id: 'late-entry' }, error: null }));
  expect(screen.queryByRole('button', { name: 'Unregister' })).not.toBeInTheDocument();
  expect(mocks.read).toHaveBeenCalledTimes(1);
  expect(onRegister).not.toHaveBeenCalled();
});
it('aborts an obsolete lookup when the parent supplies confirmed registration', async () => {
  const pending = deferred();
  mocks.read.mockReturnValue(pending.promise);
  const view = render(<TournamentLobbyCard tournament={event} />);
  await act(async () => {
    await Promise.resolve();
  });
  view.rerender(<TournamentLobbyCard tournament={event} knownRegistration />);
  expect(mocks.signals[0]?.aborted).toBe(true);
  expect(screen.getByRole('button', { name: 'Unregister' })).toBeInTheDocument();
});
it('returns only the matching viewer to their confirmed live seat and routes re-entry to review', () => {
  const live = { ...event, status: 'running' as const, on_break: true };
  const action = { owner: 'viewer-a', tournamentId: event.id, tableId: 'table' };
  const view = render(
    <TournamentLobbyCard tournament={live} knownRegistration viewerAction={action} />
  );
  expect(screen.getByText('On Break')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Return To Table' }));
  expect(mocks.navigate).toHaveBeenCalledWith('/table/table', {
    state: { tournamentSeat: { tournamentId: 'event', lobbyTabId: null } },
  });
  view.rerender(
    <TournamentLobbyCard
      tournament={live}
      knownRegistration
      viewerAction={{ ...action, tableId: null }}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Check Re-Entry' }));
  expect(mocks.navigate).toHaveBeenLastCalledWith('/tournaments/event');
  for (const bad of [{ owner: 'viewer-b' }, { tournamentId: 'other' }]) {
    view.rerender(
      <TournamentLobbyCard
        tournament={live}
        knownRegistration
        viewerAction={{ ...action, ...bad }}
      />
    );
    expect(screen.queryByRole('button', { name: 'Return To Table' })).toBeNull();
  }
  view.rerender(
    <TournamentLobbyCard tournament={event} announced knownRegistration viewerAction={action} />
  );
  expect(screen.getByText('Scheduled')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Return To Table' })).toBeNull();
  expect(mocks.read).not.toHaveBeenCalled();
});

it('keeps linked flight artwork, recorded day labels and click destinations on the same card', () => {
  const parent = '11111111-1111-4111-8111-111111111111';
  const rows = ['nightly', 'major', 'champion'].map((theme, index) => ({
    ...event,
    id: parent.slice(0, -1) + (index + 2),
    parent_tournament_id: parent,
    day_number: 1,
    flight_number: index + 1,
    name: 'Winter Classic',
    mtt_artwork: { theme },
  }));
  const rendered = render(
    <>
      {rows.map((row) => (
        <TournamentLobbyCard key={row.id} tournament={row} knownRegistration={false} />
      ))}
    </>
  );
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(screen.getAllByTestId('tournament-badge-flight').map((e) => e.textContent)).toEqual([
    'Day 1A',
    'Day 1B',
    'Day 1C',
  ]);
  const art = Array.from(rendered.container.querySelectorAll('.mtt-scene'));
  expect(art.map((e) => e.getAttribute('data-theme'))).toEqual(['nightly', 'major', 'champion']);
  for (const scene of art) fireEvent.click(scene);
  expect(mocks.navigate.mock.calls).toEqual(rows.map((row) => ['/tournaments/' + row.id]));
  expect(mocks.read).not.toHaveBeenCalled();
});
