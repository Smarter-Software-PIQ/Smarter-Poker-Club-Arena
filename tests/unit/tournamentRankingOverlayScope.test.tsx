import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TournamentTabProps } from '../../src/components/tournament/details/types';

const m = vi.hoisted(() => ({
  elimCallbacks: new Set<
    (payload: { tournamentId: string; userId: string; position: number }) => void
  >(),
  channelCreated: vi.fn(),
  watch: vi.fn(),
  warning: vi.fn(),
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    getOrCreateChannel: (key: string) => {
      m.channelCreated(key);
      const q = {
        on: () => q,
        subscribe: () => q,
      };
      return q;
    },
    removeRegisteredChannel: vi.fn(),
  },
}));

vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: (
    event: string,
    cb: (payload: { tournamentId: string; userId: string; position: number }) => void
  ) => {
    React.useEffect(() => {
      if (event !== 'PLAYER_ELIMINATED') return;
      m.elimCallbacks.add(cb);
      return () => {
        m.elimCallbacks.delete(cb);
      };
    }, [event, cb]);
  },
}));

vi.mock('../../src/components/tournament/details/useDownlineIds', () => ({
  useDownlineIds: () => ({ downlineIds: new Set(), carriesDownline: false }),
}));
vi.mock('../../src/components/tournament/details/useSatelliteAwards', () => ({
  useSatelliteAwards: () => ({ awardFor: () => ({ kind: 'unknown' }) }),
  satelliteAwardLabel: () => '',
  satelliteAwardNotice: () => null,
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => ({ warning: m.warning }) }));

import RankingTab from '../../src/components/tournament/details/RankingTab';

const props = (
  id: string,
  chips = 100,
  table = 'one',
  status: 'playing' | 'eliminated' = 'playing',
  position?: number
) =>
  ({
    tournament: { id, name: id, status: 'RUNNING', current_level: 0, prize_pool: 0 },
    entries: [
      {
        id: 'entry-' + id,
        user_id: 'same-player',
        username: 'Hero',
        chips,
        status,
        position,
        table_id: table,
      },
    ],
    tables: ['one', 'two', 'three'].map((tableId, i) => ({
      id: tableId,
      name: 'Table ' + (i + 1),
      status: 'running',
      big_blind: 10,
    })),
    blindLevels: [],
    currentUserId: null,
    onWatchPlayer: m.watch,
  }) as unknown as TournamentTabProps;

const emitElimination = (tournamentId: string, position: number) =>
  act(() => {
    for (const cb of [...m.elimCallbacks]) {
      cb({ tournamentId, userId: 'same-player', position });
    }
  });

beforeEach(() => {
  vi.useFakeTimers();
  m.elimCallbacks.clear();
  m.channelCreated.mockClear();
  m.watch.mockClear();
  m.warning.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('does not open a dead tournament_players realtime channel and isolates applied overlays per event', () => {
  const view = render(<RankingTab {...props('a')} />);
  expect(m.channelCreated).not.toHaveBeenCalled();

  emitElimination('a', 9);
  act(() => vi.advanceTimersByTime(250));
  expect(screen.getByText('Busted 9th')).toBeTruthy();

  view.rerender(<RankingTab {...props('b', 50)} />);
  expect(screen.getByRole('button', { name: 'Watch Hero, 50 Chips' })).toBeTruthy();
  expect(screen.queryByText('Busted 9th')).toBeNull();
});

it('retires pending elimination patches and pulses when the event changes', () => {
  const view = render(<RankingTab {...props('a')} />);
  emitElimination('a', 9);
  view.rerender(<RankingTab {...props('b', 50)} />);
  act(() => vi.advanceTimersByTime(250));
  expect(screen.getByRole('button', { name: 'Watch Hero, 50 Chips' })).toBeTruthy();
  expect(document.querySelector('.rk-row--moved')).toBeNull();
});

it('reflects parent table moves immediately when props advance', () => {
  const view = render(<RankingTab {...props('a', 100, 'one')} />);
  view.rerender(<RankingTab {...props('a', 100, 'two')} />);
  view.rerender(<RankingTab {...props('a', 100, 'three')} />);
  fireEvent.click(screen.getByRole('button', { name: 'Watch Hero, 100 Chips' }));
  fireEvent.click(screen.getByRole('button', { name: 'Watch' }));
  expect(m.watch).toHaveBeenCalledWith('three', 'Table 3', {
    tournamentId: 'a',
    userId: 'same-player',
    username: 'Hero',
  });
});

it('self-erases an elimination overlay once parent props agree, and clears timers on unmount', () => {
  const view = render(<RankingTab {...props('a', 100, 'one')} />);
  emitElimination('a', 9);
  act(() => vi.advanceTimersByTime(250));
  expect(screen.getByText('Busted 9th')).toBeTruthy();

  // Parent standings catch up with the elimination, then a re-entry restores playing.
  view.rerender(<RankingTab {...props('a', 0, 'one', 'eliminated', 9)} />);
  view.rerender(<RankingTab {...props('a', 500, 'two', 'playing')} />);
  expect(screen.getByRole('button', { name: 'Watch Hero, 500 Chips' })).toBeTruthy();

  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('ignores a stale elimination callback captured before switching events', () => {
  const view = render(<RankingTab {...props('a')} />);
  const [retired] = [...m.elimCallbacks];
  view.rerender(<RankingTab {...props('b', 50)} />);
  act(() => {
    retired({ tournamentId: 'a', userId: 'same-player', position: 9 });
  });
  act(() => vi.advanceTimersByTime(250));
  expect(screen.getByRole('button', { name: 'Watch Hero, 50 Chips' })).toBeTruthy();
  expect(screen.queryByText('Busted 9th')).toBeNull();
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
